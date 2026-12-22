from datetime import timedelta
from unittest.mock import patch
from uuid import uuid4

from django.contrib.auth import get_user_model
from django.utils import timezone
from rest_framework.test import APITestCase

from .models import Feedback, FeedbackReply, MaintenanceSettings


class FeedbackTests(APITestCase):
    base = '/api/v1/feedback/'

    @classmethod
    def setUpTestData(cls):
        users = get_user_model().objects
        cls.sender = users.create_user('sender')
        cls.other = users.create_user('other')
        cls.admin = users.create_user('admin', is_staff=True)
        cls.manager = users.create_user('manager', is_staff=True, is_superuser=True)

    def get(self, user, path=''):
        self.client.force_authenticate(user)
        response = self.client.get(self.base + path)
        self.assertEqual(response.status_code, 200, response.content)
        self.assertIn('no-store', response['Cache-Control'])
        return response.json()

    def post(self, user, path, payload, status=204):
        self.client.force_authenticate(user)
        response = self.client.post(self.base + path, payload, format='json')
        self.assertEqual(response.status_code, status, response.content)

    def submit(self):
        self.post(self.sender, '', {'kind': 'suggestion', 'message': '  İlk satır\nİkinci satır  '})
        return self.get(self.sender)['results'][0]

    def manage(self, item, action, status=204, **data):
        self.post(self.manager, f"{item['id']}/{action}/", {'revision': item['revision'], **data}, status)

    def test_permissions_restrict_staff_and_keep_user_messages_private(self):
        item = self.submit()
        self.assertEqual(item.keys(), {'id', 'revision', 'kind', 'message', 'created_at', 'username', 'read', 'replies'})
        self.assertEqual(item['username'], self.sender.username)
        self.assertEqual(item['message'], 'İlk satır\nİkinci satır')
        self.assertFalse(item['read'])
        self.assertEqual(item['replies'], [])
        self.assertEqual(self.get(self.other, '?sender=sender'), {'count': 0, 'results': []})
        self.assertEqual(self.get(self.manager)['results'], [item])
        for user, status in [(None, 401), (self.admin, 403), (self.sender, 403)]:
            self.client.force_authenticate(user)
            if user != self.sender:
                self.assertEqual(self.client.get(self.base).status_code, status)
                self.assertEqual(self.client.get(self.base + 'pending/').status_code, status)
                self.post(user, '', {'kind': 'bug', 'message': 'X'}, status)
                self.post(user, 'acknowledge/', {}, status)
            self.assertEqual(self.client.get(self.base + 'unread-count/').status_code, status)
            for action in ('read', 'reply', 'remove'):
                self.post(user, f"{item['id']}/{action}/", {'revision': item['revision']}, status)
        self.post(self.manager, '', {'kind': 'bug', 'message': 'X'}, 403)
        self.assertEqual(self.client.get(self.base + 'pending/').status_code, 403)
        self.post(self.manager, 'acknowledge/', {}, 403)
        self.assertEqual(self.get(self.sender)['results'], [item])

    def test_submission_validation_and_private_logging(self):
        for changes in ({'message': ''}, {'message': ' \n '}, {'message': 'X' * 2001}, {'message': '\0'},
                        {'message': 123}, {'kind': 'unknown'}, {'read': True}, {'sender': self.other.pk}):
            with self.subTest(fields=changes.keys()):
                self.post(self.sender, '', {'kind': 'bug', 'message': 'X', **changes}, 400)
        self.assertFalse(Feedback.objects.exists())
        message = 'Ö' * 2000
        with self.assertLogs('apps', level='INFO') as logs:
            for kind in ('bug', 'complaint', 'request', 'suggestion'):
                self.post(self.sender, '', {'kind': kind, 'message': f' {message} '})
        self.assertNotIn(message, str(logs.output))
        self.assertEqual(Feedback.objects.filter(message=message).count(), 4)

    def test_superuser_management_is_independent_of_staff_access(self):
        item = self.submit()
        self.manager.is_staff = False
        self.assertEqual(self.get(self.manager)['results'], [item])
        self.manage(item, 'reply', code='seen')
        self.assertEqual(self.get(self.manager, 'unread-count/'), {'count': 0})
        self.post(self.manager, '', {'kind': 'bug', 'message': 'X'}, 403)
        self.manager.is_active = False
        self.assertEqual(self.client.get(self.base).status_code, 403)
        self.manage(item, 'remove', 403)

    def test_pagination_is_scoped_and_newest_first(self):
        rows = Feedback.objects.bulk_create([
            Feedback(sender=self.sender, kind='bug', message=str(i)) for i in range(21)
        ])
        Feedback.objects.filter(pk=rows[0].pk).update(created_at=timezone.now() - timedelta(days=1))
        Feedback.objects.create(sender=self.other, kind='request', message='other')
        first = self.get(self.sender, '?page=1&page_size=100')
        self.assertEqual(first['count'], 21)
        self.assertEqual(len(first['results']), 20)
        self.assertEqual([row['message'] for row in self.get(self.sender, '?page=2')['results']], ['0'])
        self.assertEqual(self.get(self.sender, '?page=3'), {'count': 21, 'results': []})
        for page in ('0', '-1', 'x'):
            self.assertEqual(self.client.get(self.base + '?page=' + page).status_code, 400)
        self.assertEqual(self.get(self.manager)['count'], 22)

    def test_read_and_reply_claim_revisions_and_reject_stale_actions(self):
        original = self.submit()
        self.assertEqual(self.get(self.manager, 'unread-count/'), {'count': 1})
        self.manage(original, 'read')
        read = self.get(self.manager)['results'][0]
        self.assertTrue(read['read'])
        self.assertNotEqual(original['revision'], read['revision'])
        self.assertEqual(self.get(self.manager, 'unread-count/'), {'count': 0})
        self.manage(read, 'reply', 400, code='custom')
        self.manage(read, 'reply', 400, code='thanks', message='X')
        self.manage(read, 'reply', code='thanks')
        self.manage(read, 'reply', 409, code='thanks')
        self.manage(read, 'remove', 409)
        self.manage(read, 'read', 409)
        self.assertEqual([x['code'] for x in self.get(self.sender, 'pending/')], ['thanks'])

    def test_only_sender_can_acknowledge_each_reply_and_removal_clears_history(self):
        item = self.submit()
        self.manage(item, 'reply', code='review')
        updated = self.get(self.sender)['results'][0]
        self.assertTrue(updated['read'])
        self.assertEqual(self.get(self.manager, 'unread-count/'), {'count': 0})
        with patch('django.utils.timezone.now', return_value=timezone.now() + timedelta(seconds=1)):
            self.manage(updated, 'reply', code='resolved')
        latest = self.get(self.sender)['results'][0]
        self.assertEqual([reply['code'] for reply in latest['replies']], ['review', 'resolved'])
        pending = [{**reply, 'feedback_id': item['id']} for reply in latest['replies']]
        self.assertEqual(self.get(self.other, 'pending/'), [])
        self.assertEqual(self.get(self.sender, 'pending/'), pending)
        receipt = {'feedback_id': item['id'], 'id': pending[0]['id']}
        self.post(self.other, 'acknowledge/', receipt, 404)
        self.post(self.sender, 'acknowledge/', {**receipt, 'feedback_id': str(uuid4())}, 404)
        self.assertEqual(self.get(self.sender, 'pending/'), pending)
        self.post(self.sender, 'acknowledge/', receipt)
        self.post(self.sender, 'acknowledge/', receipt)
        self.assertEqual(self.get(self.sender, 'pending/'), pending[1:])
        self.assertEqual(self.get(self.sender)['results'], [latest])
        self.manage(latest, 'remove')
        self.manage(latest, 'reply', 404, code='thanks')
        self.post(self.sender, 'acknowledge/', receipt, 404)
        self.assertEqual(self.get(self.sender, 'pending/'), [])
        self.assertEqual(self.get(self.sender)['count'], 0)
        self.assertEqual(self.get(self.manager)['count'], 0)
        self.assertFalse(Feedback.objects.exists())
        self.assertFalse(FeedbackReply.objects.exists())

    def test_maintenance_preserves_the_interactive_access_policy(self):
        MaintenanceSettings.objects.create(pk=1, enabled=True, title='Bakım')
        self.post(self.sender, '', {'kind': 'bug', 'message': 'X'}, 503)
        self.assertEqual(self.client.get(self.base + 'pending/').status_code, 503)
        self.assertEqual(self.get(self.manager, 'unread-count/'), {'count': 0})
