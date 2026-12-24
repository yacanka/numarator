import json
from datetime import datetime, timezone
from io import BytesIO
from unittest.mock import patch
from uuid import uuid4

from django.contrib.auth import get_user_model
from django.test import override_settings
from openpyxl import load_workbook
from rest_framework.test import APIClient, APITestCase

from apps.core.models import Role, UserRole
from apps.formats.models import DocumentFormat, FormatSequence
from apps.integrations.models import ApiCredential
from .historical import row_errors
from .models import GeneratedDocument, HistoricalImport


def row(number):
    return {'number': number}


@override_settings(CACHES={'default': {'BACKEND': 'django.core.cache.backends.locmem.LocMemCache'}})
class HistoricalTests(APITestCase):
    base = '/api/v1/documents/'
    url = base + 'historical/'

    @classmethod
    def setUpTestData(cls):
        cls.staff = get_user_model().objects.create_user('importer', is_staff=True)
        cls.manager = get_user_model().objects.create_user('editor')
        UserRole.objects.create(user=cls.manager, role=Role.FORMAT_MANAGER)
        cls.fmt = DocumentFormat.objects.create(
            code='ARCHIVE', name='Archive', status='active',
            segments_config=[{'type': 'sequence', 'config': {'padding': 3}}],
        )
        cls.other = DocumentFormat.objects.create(code='OTHER', name='Other', status='deprecated')

    def setUp(self):
        self.client.force_authenticate(self.staff)

    def submit(self, *rows, preview=False, fmt=None, request_id=None, status=200):
        payload = {'format_id': str((fmt or self.fmt).pk), 'rows': rows}
        if not preview:
            payload['request_id'] = str(request_id or uuid4())
        url = self.url + ('preview/' if preview else '')
        response = self.client.post(url, json.dumps(payload), content_type='application/json')
        self.assertEqual(response.status_code, status, response.content)
        return response.json()

    def test_staff_only_and_non_deleted_format_required(self):
        for user, status in ((None, 401), (self.manager, 403)):
            self.client.force_authenticate(user)
            for preview in (False, True):
                self.submit(row('01'), preview=preview, status=status)
        self.client.force_authenticate(self.staff)
        self.other.delete()
        for preview in (False, True):
            self.submit(row('01'), preview=preview, fmt=self.other, status=404)
            self.submit(preview=preview, status=400)
            self.submit(*(row(str(i)) for i in range(101)), preview=preview, status=400)
        self.submit(row('01'), request_id='invalid', status=400)
        self.submit(row('01'), request_id=uuid4().hex, status=400)
        payload = {'format_id': str(self.fmt.pk), 'rows': [row('01')]}
        self.assertEqual(self.client.post(self.url, payload, format='json').status_code, 400)
        self.assertFalse(GeneratedDocument.objects.exists())
        self.assertFalse(HistoricalImport.objects.exists())

    def test_every_invalid_or_duplicate_row_is_flagged_without_writes(self):
        self.assertEqual(self.submit(row('OLD'), fmt=self.other)['created'], 1)
        GeneratedDocument.objects.get().cancel()
        rows = [row('OLD'), row(' OLD '), row('A'), row(' A'), row('old'), row(' '), row('X' * 201),
                row('A\n'), row('\0'), row('\ud800'), row(5), None, {}, {'number': 'B', 'date': '2021-03-05'}]
        result = self.submit(*rows, preview=True)
        self.assertEqual(result['created'], 0)
        self.assertEqual([e['row'] for e in result['errors']], [1, 2, 3, 4, *range(6, len(rows) + 1)])
        self.assertEqual(self.submit(*rows), result)
        self.assertEqual(GeneratedDocument.objects.count(), 1)
        self.assertEqual(HistoricalImport.objects.count(), 1)
        self.assertFalse(FormatSequence.objects.exists())

    def test_save_rechecks_after_preview_and_allows_retry_of_rejected_batch(self):
        request_id = uuid4()
        rows = [row('H'), row('001')]
        self.assertEqual(self.submit(*rows, preview=True), {'created': 0, 'errors': []})
        self.assertFalse(HistoricalImport.objects.exists())
        self.fmt.get_generator().generate(user=self.staff).cancel()
        result = self.submit(*rows, request_id=request_id)
        self.assertEqual([e['row'] for e in result['errors']], [2])
        self.assertEqual(result['created'], 0)
        self.assertFalse(GeneratedDocument.objects.filter(document_number='H').exists())
        self.assertFalse(HistoricalImport.objects.exists())
        self.assertEqual(self.submit(row('H'), request_id=request_id)['created'], 1)

    def test_successful_replay_is_scoped_to_actor_and_normalized_payload(self):
        request_id = uuid4()
        result = self.submit(row(' \ufeff0005 '), row('🙂' * 200), request_id=request_id)
        self.assertEqual(result, {'created': 2, 'errors': []})
        GeneratedDocument.objects.get(document_number='0005').cancel()
        self.assertEqual(self.submit(row('0005'), row('🙂' * 200), request_id=request_id), result)
        self.submit(row('different'), request_id=request_id, status=409)
        self.submit(row('0005'), row('🙂' * 200), request_id=request_id, fmt=self.other, status=409)
        self.assertEqual(GeneratedDocument.objects.count(), 2)
        self.assertEqual(HistoricalImport.objects.count(), 1)
        self.client.force_authenticate(get_user_model().objects.create_user('second', is_staff=True))
        self.assertEqual(self.submit(row('different'), request_id=request_id)['created'], 1)

    def test_unique_index_prevents_partial_save_when_a_racing_format_claims_a_number(self):
        self.submit(row('TAKEN'), fmt=self.other)
        # Simulate an earlier read snapshot that did not see the competing insert.
        with patch('apps.documents.historical.row_errors') as check:
            check.side_effect = lambda rows, errors: [] if check.call_count == 1 else row_errors(rows, errors)
            result = self.submit(row('FIRST'), row('TAKEN'))
        self.assertEqual(result['created'], 0)
        self.assertEqual([error['row'] for error in result['errors']], [2])
        self.assertFalse(GeneratedDocument.objects.filter(document_number='FIRST').exists())
        self.assertEqual(HistoricalImport.objects.count(), 1)

    @override_settings(TIME_ZONE='UTC')
    def test_import_time_and_importer_appear_in_list_detail_and_excel(self):
        with patch('django.utils.timezone.now', return_value=datetime(2026, 5, 1, tzinfo=timezone.utc)):
            self.fmt.get_generator().generate(user=self.staff)
        instant = datetime(2026, 5, 2, 21, 30, tzinfo=timezone.utc)
        with patch('django.utils.timezone.now', return_value=instant):
            self.assertEqual(self.submit(row('today'), row('=2+2'))['created'], 2)
        listed = self.client.get(self.base).json()['data']
        self.assertEqual([item['document_number'] for item in listed], ['=2+2', 'today', '001'])
        self.assertFalse(listed[2]['is_historical'])
        self.assertIsNone(listed[2]['imported_at'])
        detail = self.client.get(self.base + str(listed[0]['id']) + '/').json()['data']
        for item in [listed[0], detail]:
            self.assertTrue(item['is_historical'])
            self.assertEqual(item['status'], 'active')
            self.assertIsNone(item['sequence_value'])
            self.assertIsNone(item['generated_by'])
            self.assertEqual(item['generated_by_username'], '')
            self.assertEqual(item['generated_at'], item['imported_at'])
            self.assertEqual(item['imported_by'], self.staff.pk)
            self.assertEqual(item['imported_by_username'], self.staff.username)
            self.assertEqual(item['imported_at'], '2026-05-02T21:30:00Z')
        # API filters use the configured timezone (UTC here), Excel uses Istanbul.
        filters = {'date_from': '2026-05-02', 'date_to': '2026-05-02'}
        self.assertEqual(self.client.get(self.base, filters).json()['data'], listed[:2])
        with self.assertNumQueries(1):
            response = self.client.get(self.base + 'export/')
        sheet = load_workbook(BytesIO(b''.join(response.streaming_content))).active
        self.assertTrue(response.closed)
        self.assertEqual(sheet['A5'].value, '=2+2')
        self.assertEqual(sheet['A5'].data_type, 's')
        self.assertIsNone(sheet['F5'].value)
        self.assertIsNone(sheet['G5'].value)
        self.assertEqual(sheet['H5'].value, datetime(2026, 5, 3))
        self.assertEqual(sheet['H5'].number_format, 'dd.mm.yyyy')
        self.assertEqual(sheet['L5'].value, 'Geçmiş belge')
        self.assertEqual(sheet['M5'].value, self.staff.username)
        self.assertEqual(sheet['N5'].value, datetime(2026, 5, 3, 0, 30))

    @override_settings(TIME_ZONE='UTC')
    def test_totals_include_imports_but_recent_and_usage_never_do(self):
        instant = datetime(2026, 5, 2, 21, 30, tzinfo=timezone.utc)
        with patch('django.utils.timezone.now', return_value=instant):
            self.fmt.get_generator().generate(user=self.staff)
            self.submit(row('X'), row('Y'))
            stats = self.client.get(self.base + 'stats/').json()['data']
            formats = self.client.get('/api/v1/formats/stats/').json()['data']
        self.assertEqual(stats['total_generated'], 3)
        self.assertEqual(stats['active_count'], 3)
        self.assertEqual(stats['by_format'][0]['count'], 3)
        for key in ('today_count', 'this_week_count', 'this_month_count'):
            self.assertEqual(stats[key], 3)
        self.assertEqual(sum(day['count'] for day in stats['activity']), 3)
        self.assertEqual(stats['daily_trend'], [{'date': '2026-05-02', 'count': 3}])
        self.assertEqual(formats['total_documents'], 3)
        self.assertEqual(formats['today_documents'], 3)
        self.assertEqual(formats['month_documents'], 3)
        self.assertEqual(self.fmt.total_generated, 3)
        for scope in ('all', 'mine'):
            recent = self.client.get(self.base + 'recent/', {'scope': scope}).json()['data']
            self.assertEqual([doc['document_number'] for doc in recent], ['001'])
        self.assertEqual(self.client.get('/api/v1/analytics/').json()['total'], 1)

    @override_settings(TIME_ZONE='Europe/Istanbul')
    def test_calendar_and_document_filter_agree_across_month_and_week_boundaries(self):
        # Monday 1 June starts at 21:00 UTC on Sunday.
        with patch('django.utils.timezone.now', return_value=datetime(2026, 5, 31, 20, 59, tzinfo=timezone.utc)):
            self.submit(row('EARLIER'))
        with patch('django.utils.timezone.now', return_value=datetime(2026, 5, 31, 21, tzinfo=timezone.utc)):
            for _ in range(3):
                self.fmt.get_generator().generate(user=self.staff)
            self.submit(row('X'), row('Y'))
            stats = self.client.get(self.base + 'stats/').json()['data']
        for key in ('today_count', 'this_week_count', 'this_month_count'):
            self.assertEqual(stats[key], 5)
        self.assertEqual([day['count'] for day in stats['activity'][-3:]], [0, 1, 5])
        for day in stats['activity'][-3:]:
            query = {'date_from': day['date'], 'date_to': day['date']}
            self.assertEqual(self.client.get(self.base, query).json()['pagination']['count'], day['count'])

    def test_single_bulk_and_integration_skip_long_runs_including_cancelled(self):
        counter = FormatSequence.objects.create(format=self.fmt, period_key='ALL', current_value=120)
        self.assertEqual(self.submit(*(row(str(i)) for i in range(150, 250)))['created'], 100)
        GeneratedDocument.objects.get(document_number='150').cancel()
        counter.refresh_from_db()
        self.assertEqual(counter.current_value, 120)
        self.assertEqual(self.fmt.get_generator().generate().sequence_value, 121)
        response = self.client.post(f'/api/v1/formats/{self.fmt.id}/generate/', {'count': 30}, format='json')
        self.assertEqual(response.status_code, 200)
        self.assertEqual([doc['sequence_value'] for doc in response.data['data']], [*range(122, 150), 250, 251])
        self.submit(*(row(str(i)) for i in range(252, 260)), fmt=self.other)
        _, token = ApiCredential.issue(owner=self.staff, name='archive', scopes=['numbers:generate'])
        response = APIClient().post('/api/private/v1/numbers/', {'format_code': self.fmt.code}, format='json',
                                    HTTP_X_API_KEY=token, HTTP_IDEMPOTENCY_KEY='archive')
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data['data']['document_number'], '260')
        counter.refresh_from_db()
        self.assertEqual(counter.current_value, 260)

    def test_group_resume_ignores_imports_and_collision_preserves_step(self):
        self.fmt.segments_config.insert(0, {'type': 'select', 'config': {
            'key': 'unit', 'group_sequence': True, 'options': [{'label': 'Unit', 'code': 'A'}],
        }})
        self.fmt.sequence_step = 2
        self.fmt.save()
        self.submit(*(row(f'A{i:03}') for i in range(1, 20, 2)))
        generator = self.fmt.get_generator()
        generator.resume_current_period()
        self.assertFalse(self.fmt.sequences.exists())
        self.assertEqual(generator.generate({'unit': 'A'}).document_number, 'A021')
        self.assertEqual(self.fmt.sequences.get().current_value, 21)

    def test_no_free_number_before_overflow_and_random_only_collisions_roll_back(self):
        maximum = 2**63 - 1
        counter = FormatSequence.objects.create(format=self.fmt, period_key='ALL', current_value=maximum - 2)
        self.submit(row(str(maximum - 1)), row(str(maximum)), row('FIXED'))
        with self.assertRaisesMessage(ValueError, 'integer range'):
            self.fmt.get_generator().generate()
        counter.refresh_from_db()
        self.assertEqual(counter.current_value, maximum - 2)
        self.other.segments_config = [{'type': 'random', 'config': {'length': 5, 'pattern': 'FIXED'}}]
        with self.assertRaisesMessage(RuntimeError, 'unique document number'):
            self.other.get_generator().generate()
        self.assertFalse(self.other.sequences.exists())
