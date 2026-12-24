from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase

from .models import Role, UserRole


class AnnouncementTests(APITestCase):
    url = '/api/v1/announcements/'
    pending_url = url + 'pending/'
    acknowledge_url = url + 'acknowledge/'
    now = datetime(2026, 1, 3, 20, 59, tzinfo=timezone.utc)
    fields = {
        'title': 'Duyuru', 'description': 'Birinci satır\nİkinci satır', 'kind': 'info',
        'audience': 'all', 'roles': [], 'users': [], 'frequency': 'once',
        'starts_at': None, 'ends_at': None, 'active': True,
    }

    @classmethod
    def setUpTestData(cls):
        cls.admin = get_user_model().objects.create_user('admin', is_staff=True)
        cls.member = get_user_model().objects.create_user('member')
        cls.other = get_user_model().objects.create_user('other')
        UserRole.objects.create(user=cls.member, role=Role.OPERATOR)

    def create(self, **changes):
        self.client.force_authenticate(self.admin)
        # Distinguish successive publications even on low-resolution system clocks.
        self.publish_time = getattr(self, 'publish_time', self.now) + timedelta(seconds=1)
        with patch('django.utils.timezone.now', return_value=self.publish_time):
            response = self.client.post(self.url, {**self.fields, **changes}, format='json')
        self.assertEqual(response.status_code, 201, response.data)
        return response.json()

    def pending(self, user):
        self.client.force_authenticate(user)
        response = self.client.get(self.pending_url)
        self.assertEqual(response.status_code, 200)
        self.assertIn('no-store', response['Cache-Control'])
        return response.json()

    def acknowledge(self, *items):
        receipts = [{'id': item['id'], 'revision': item['revision']} for item in items]
        return self.client.post(self.acknowledge_url, {'receipts': receipts}, format='json')

    def test_only_staff_can_manage_and_slides_hide_audience(self):
        item = self.create(audience='users', users=[self.member.pk])
        detail = self.url + item['id'] + '/'
        self.assertEqual(self.client.get(self.url).json(), [item])
        self.assertEqual(self.client.delete(detail).status_code, 405)
        self.client.force_authenticate(None)
        for url in (self.url, self.pending_url):
            self.assertEqual(self.client.get(url).status_code, 401)
        self.assertEqual(self.acknowledge(item).status_code, 401)
        self.assertEqual(self.pending(self.other), [])
        self.assertEqual(self.acknowledge(item).status_code, 409)
        self.assertEqual(self.client.get(self.url).status_code, 403)
        self.assertEqual(self.client.post(self.url, self.fields, format='json').status_code, 403)
        self.assertEqual(self.client.put(detail, item, format='json').status_code, 403)
        self.assertEqual(self.pending(self.member), [
            {field: item[field] for field in ('id', 'revision', 'title', 'description', 'kind')}
        ])

    def test_archived_target_cannot_be_selected_but_existing_announcement_can_be_retired(self):
        item = self.create(audience='users', users=[self.member.pk])
        self.assertEqual(self.client.delete(f'/api/v1/users/{self.member.pk}/').status_code, 204)
        detail = self.url + item['id'] + '/'
        self.assertEqual(self.client.put(detail, item, format='json').status_code, 400)
        self.assertEqual(self.client.put(detail, dict(item, active=False), format='json').status_code, 200)

    def test_targets_and_exclusive_end(self):
        self.create(active=False)
        self.create(ends_at=self.now.isoformat())
        self.create(starts_at=(self.now + timedelta(seconds=1)).isoformat())
        self.create(audience='roles', roles=['admin'], title='Yönetim')
        self.create(audience='roles', roles=['viewer'], title='İzleyiciler')
        self.create(audience='roles', roles=['operator'], title='Operatörler')
        self.create(starts_at=self.now.isoformat(), title='Herkes')
        with patch('django.utils.timezone.now', return_value=self.now):
            for user, title in ((self.member, 'Operatörler'), (self.other, 'İzleyiciler'), (self.admin, 'Yönetim')):
                self.assertEqual([x['title'] for x in self.pending(user)], ['Herkes', title])

    def test_only_explicit_acknowledgement_marks_slides_for_this_account(self):
        once = self.create()
        daily = self.create(frequency='daily')
        always = self.create(frequency='always')
        with patch('django.utils.timezone.now', return_value=self.now):
            slides = self.pending(self.member)
            self.assertEqual([x['id'] for x in slides], [always['id'], daily['id'], once['id']])
            self.assertEqual(self.pending(self.member), slides)
            self.assertEqual(self.acknowledge(*slides).status_code, 204)
            self.assertEqual(self.acknowledge(*slides).status_code, 204)
            self.assertEqual(self.pending(self.member), slides[:1])
            self.assertEqual(self.pending(self.other), slides)
        with patch('django.utils.timezone.now', return_value=self.now + timedelta(minutes=1)):
            self.assertEqual(self.pending(self.member), slides[:2])

    def test_stale_batch_is_atomic_and_edits_require_new_confirmation(self):
        first = self.create()
        second = self.create()
        detail = self.url + second['id'] + '/'
        self.client.force_authenticate(self.member)
        self.assertEqual(self.acknowledge(second).status_code, 204)
        self.client.force_authenticate(self.admin)
        updated = self.client.put(detail, {**second, 'title': 'Yeni'}, format='json').json()
        self.assertNotEqual(updated['revision'], second['revision'])
        self.assertEqual(self.client.put(detail, second, format='json').status_code, 409)
        self.client.force_authenticate(self.member)
        self.assertEqual(self.acknowledge(first, second).status_code, 409)
        self.assertEqual([x['title'] for x in self.pending(self.member)], ['Yeni', first['title']])
        self.client.force_authenticate(self.admin)
        self.assertEqual(self.client.put(detail, {**updated, 'active': False}, format='json').status_code, 200)
        self.assertEqual([x['id'] for x in self.pending(self.member)], [first['id']])
        self.assertEqual(self.acknowledge(updated).status_code, 409)

    def test_reject_invalid_content_and_targets(self):
        self.client.force_authenticate(self.admin)
        for case in (
            {'title': ' '}, {'title': 'X' * 161}, {'description': 'X' * 4001}, {'description': ''},
            {'kind': 'other'}, {'frequency': 'other'}, {'audience': 'users'}, {'audience': 'roles'},
            {'audience': 'roles', 'roles': ['missing']}, {'audience': 'users', 'users': [9999]},
            {'starts_at': self.now.isoformat(), 'ends_at': self.now.isoformat()},
        ):
            with self.subTest(fields=case.keys()):
                response = self.client.post(self.url, {**self.fields, **case}, format='json')
                self.assertEqual(response.status_code, 400)
        self.assertEqual(self.acknowledge().status_code, 400)
        self.assertEqual(self.client.get(self.url).json(), [])
