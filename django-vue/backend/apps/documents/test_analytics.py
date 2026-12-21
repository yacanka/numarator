from datetime import datetime, timedelta, timezone

from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase

from apps.formats.models import DocumentFormat, FormatCategory
from apps.integrations.models import ApiCredential
from .models import DocumentStatus, GeneratedDocument


class AnalyticsTests(APITestCase):
    url = '/api/v1/analytics/'
    # Monday 00:00 in Istanbul
    monday = datetime(2026, 5, 31, 21, tzinfo=timezone.utc)

    @classmethod
    def setUpTestData(cls):
        cls.admin = get_user_model().objects.create_user('admin', is_staff=True)
        cls.user = get_user_model().objects.create_user('member')
        cls.category = FormatCategory.objects.create(code='A', name='Birinci')
        cls.first = DocumentFormat.objects.create(code='ONE', name='İlk', category=cls.category)
        cls.second = DocumentFormat.objects.create(code='TWO', name='İkinci')
        cls.credential, _ = ApiCredential.issue(owner=cls.user, name='Example')
        DocumentStatus.objects.create(code='special', name='Özel', color='#113355')
        rows = (
            (-1, cls.user, cls.first, 'used', None),
            (0, cls.user, cls.first, 'active', None),
            (0, cls.user, cls.first, 'cancelled', None),
            (10, cls.user, cls.first, 'special', cls.credential),
            (20, cls.admin, cls.second, 'active', None),
            (86400, None, cls.second, 'active', None),
        )
        for i, (seconds, user, fmt, status, key) in enumerate(rows):
            GeneratedDocument.objects.create(
                document_number=f'N-{i}', sequence_value=i, format=fmt, source_credential=key,
                generated_by=user, status=status, generated_at=cls.monday + timedelta(seconds=seconds),
            )

    def report(self, **params):
        self.client.force_authenticate(self.admin)
        response = self.client.get(self.url, params)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertIn('no-store', response['Cache-Control'])
        return response.json()

    def test_staff_only_and_valid_filters(self):
        self.assertEqual(self.client.get(self.url).status_code, 401)
        self.client.force_authenticate(self.user)
        self.assertEqual(self.client.get(self.url).status_code, 403)
        self.client.force_authenticate(self.admin)
        for params in [
            {'date_from': '2026-05-01', 'date_to': '2026-04-30'}, {'date_from': '2026-02-29'},
            {'source': 'other'}, {'format_id': 'unknown'}, {'generated_by': -1}, {'category': 'ab'},
            {'date_from': '2026-1-1'},
        ]:
            self.assertEqual(self.client.get(self.url, params).status_code, 400)

    def test_all_sections_and_manual_user_ranking(self):
        data = self.report()
        self.assertEqual((data['total'], data['manual'], data['integration']), (6, 5, 1))
        self.assertEqual(self.report(date_from='0001-01-01')['total'], 6)
        self.assertEqual(data['first_day'], '2026-05-31')
        self.assertEqual(data['days'], [
            {'date': '2026-05-31', 'count': 1}, {'date': '2026-06-01', 'count': 4},
            {'date': '2026-06-02', 'count': 1},
        ])
        self.assertEqual(data['hours'], [
            {'weekday': 0, 'hour': 0, 'count': 4}, {'weekday': 1, 'hour': 0, 'count': 1},
            {'weekday': 6, 'hour': 23, 'count': 1},
        ])
        self.assertIn({'code': 'special', 'name': 'Özel', 'color': '#113355', 'count': 1}, data['statuses'])
        self.assertIn({'code': 'expired', 'name': 'Süresi Doldu', 'color': '#f0a020', 'count': 0}, data['statuses'])
        self.assertEqual(sum(x['count'] for x in data['statuses']), 6)
        self.assertEqual(data['formats'][0], {
            'id': str(self.first.pk), 'code': self.first.code, 'name': self.first.name, 'count': 4,
        })
        self.assertEqual([x['count'] for x in data['users']], [3, 1])
        self.assertEqual(data['users'][0]['username'], self.user.username)
        self.assertEqual(datetime.fromisoformat(data['users'][0]['last_at']), self.monday)

    def test_intersect_filters_and_apply_local_inclusive_dates(self):
        params = {'date_from': '2026-06-01', 'date_to': '2026-06-01'}
        self.assertEqual(self.report(**params)['total'], 4)
        self.assertEqual(self.report(**params, source='manual')['total'], 3)
        self.assertEqual(self.report(**params, category=self.category.pk)['total'], 3)
        data = self.report(**params, generated_by=self.user.pk, category=self.category.pk, format_id=self.first.pk)
        self.assertEqual((data['total'], data['integration']), (2, 0))
        self.assertEqual(data['first_day'], params['date_from'])
        self.assertEqual(self.report(source='integration')['users'], [])
        self.assertEqual(self.report(format_id=self.second.pk, category=self.category.pk)['total'], 0)
        empty = self.report(source='integration', generated_by=self.user.pk)
        self.assertEqual([empty[k] for k in ('total', 'integration', 'manual')], [0, 0, 0])
        self.assertIsNone(empty['first_day'])
        for section in ('days', 'hours', 'formats', 'users'):
            self.assertEqual(empty[section], [])
        self.assertEqual(empty['statuses'], [
            {'code': status.code, 'name': status.name, 'color': status.color, 'count': 0}
            for status in DocumentStatus.objects.order_by('code')
        ])
