from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from importlib import import_module
from threading import Event
from types import SimpleNamespace
from unittest.mock import patch

from django.apps import apps
from django.contrib.auth import get_user_model
from apps.core.models import Role, UserRole
from django.db import connection, connections
from django.test import TransactionTestCase, override_settings
from rest_framework.test import APIClient

from apps.documents.models import GeneratedDocument
from apps.integrations.models import ApiCredential, IdempotencyRecord
from apps.integrations.services import generate_idempotently
from .models import DocumentFormat


@override_settings(TIME_ZONE='Europe/Istanbul')
class FormatLifecycleTests(TransactionTestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_user('operator')
        UserRole.objects.create(user=self.user, role=Role.FORMAT_MANAGER)
        self.web = APIClient()
        self.web.force_authenticate(self.user)
        self.fmt = DocumentFormat.objects.create(
            name='Order', code='ORDER', status='active',
            segments_config=[{'type': 'sequence', 'config': {'padding': 4}}],
        )
        self.url = f'/api/v1/formats/{self.fmt.pk}/'

    def test_delete_after_lookup_prevents_first_issue_and_receipt(self):
        _, key = ApiCredential.issue(owner=self.user, name='Orders', scopes=['numbers:generate'])
        ready, resume = Event(), Event()

        def pause(**kwargs):
            ready.set()
            self.assertTrue(resume.wait(10))
            return generate_idempotently(**kwargs)

        def request():
            try:
                return APIClient().post('/api/private/v1/numbers/', {'format_code': 'ORDER'},
                                        format='json', HTTP_X_API_KEY=key, HTTP_IDEMPOTENCY_KEY='order')
            finally:
                connections.close_all()

        with patch('apps.integrations.private_views.generate_idempotently', pause), ThreadPoolExecutor(1) as pool:
            future = pool.submit(request)
            try:
                self.assertTrue(ready.wait(10))
                self.assertEqual(self.web.delete(self.url).status_code, 200)
            finally:
                resume.set()
            self.assertEqual(future.result(timeout=10).status_code, 404)
        self.assertFalse(GeneratedDocument.objects.exists())
        self.assertFalse(IdempotencyRecord.objects.exists())
        self.assertFalse(self.fmt.sequences.exists())

    def test_format_choices_skip_previews_and_document_counts(self):
        with patch.object(DocumentFormat, 'generate_preview', side_effect=AssertionError):
            response = self.web.get('/api/v1/formats/', {'compact': '1', 'status': 'active'})
        self.assertEqual(response.data['data'], [
            {'id': str(self.fmt.pk), 'code': 'ORDER', 'name': 'Order', 'status': 'active'},
        ])
        self.assertEqual(response.data['pagination']['count'], 1)

    def test_web_generation_requires_the_same_context_as_private_generation(self):
        self.fmt.segments_config.insert(0, {'type': 'context', 'config': {'key': 'branch'}})
        self.fmt.save()
        missing = self.web.post(self.url + 'generate/', {}, format='json')
        self.assertEqual(missing.status_code, 400)
        self.assertIn('branch', missing.data['error']['details']['context_data'])
        self.assertFalse(self.fmt.sequences.exists())
        response = self.web.post(self.url + 'generate/', {'context_data': {'branch': 'TR'}}, format='json')
        self.assertEqual(response.data['data']['document_number'], 'TR0001')

    def test_deleted_code_is_reserved(self):
        self.assertEqual(self.web.delete(self.url).status_code, 200)
        response = self.web.post('/api/v1/formats/', {
            'code': 'ORDER', 'name': 'New', 'segments_config': self.fmt.segments_config,
        }, format='json')
        self.assertEqual(response.status_code, 400)
        self.assertIn('code', response.data['error']['details'])

    def test_changed_step_applies_to_next_batch(self):
        self.fmt.get_generator().generate()
        self.assertEqual(self.web.patch(self.url, {'sequence_step': 5}, format='json').status_code, 200)
        batch = self.web.post(self.url + 'generate/', {'count': 2}, format='json')
        self.assertEqual([doc['sequence_value'] for doc in batch.data['data']], [6, 11])
        self.assertEqual(self.fmt.sequences.get().step, 5)
        self.assertEqual(self.web.delete(self.url).status_code, 400)

    def test_migration_preserves_highest_counter_in_last_issued_year(self):
        self.fmt.segments_config = [{'type': 'date'}, {'type': 'yearly_sequence'}]
        self.fmt.save()
        old = self.fmt.sequences.create(period_key='ALL', current_value=41)
        boundary = datetime(2025, 12, 31, 21, tzinfo=timezone.utc)
        self.fmt.sequences.filter(pk=old.pk).update(updated_at=boundary)
        migration = import_module('apps.formats.migrations.0002_yearly_sequences')
        editor = SimpleNamespace(connection=connection)
        migration.use_yearly_period(apps, editor)
        self.fmt.refresh_from_db()
        self.assertEqual(self.fmt.sequence_reset_period, 'yearly')
        self.assertEqual(self.fmt.sequences.get(period_key='2026').current_value, 41)
        self.fmt.sequences.filter(period_key='2026').update(current_value=52)
        DocumentFormat.objects.filter(pk=self.fmt.pk).update(sequence_reset_period='never')
        migration.use_yearly_period(apps, editor)
        self.assertEqual(dict(self.fmt.sequences.values_list('period_key', 'current_value')),
                         {'ALL': 41, '2026': 52})

    def test_migration_keeps_yearless_counters_running_across_new_year(self):
        migration = import_module('apps.formats.migrations.0002_yearly_sequences')
        self.fmt.segments_config = [{'type': 'yearly_sequence'}]
        self.fmt.save()
        other = DocumentFormat.objects.create(
            name='Month', code='MONTH',
            segments_config=[{'type': 'date', 'config': {'format': 'MM'}}, {'type': 'yearly_sequence'}],
        )
        with patch('django.utils.timezone.now', return_value=datetime(2026, 12, 31, 20, tzinfo=timezone.utc)):
            self.fmt.sequences.create(period_key='ALL', current_value=5)
        with patch('django.utils.timezone.now', return_value=datetime(2026, 12, 31, 21, tzinfo=timezone.utc)):
            migration.use_yearly_period(apps, SimpleNamespace(connection=connection))
            unified = import_module('apps.formats.migrations.0003_single_sequence')
            unified.unify_sequences(apps, SimpleNamespace(connection=connection))
            self.fmt.refresh_from_db()
            self.assertEqual(self.fmt.segments_config, [{'type': 'sequence'}])
            other.refresh_from_db()
            self.assertEqual(self.fmt.sequence_reset_period, 'never')
            self.assertEqual(other.sequence_reset_period, 'never')
            self.assertEqual(self.web.patch(self.url, {'name': 'Legacy'}, format='json').status_code, 200)
            self.assertEqual(self.fmt.get_generator().generate().document_number, '0006')
            self.assertEqual(self.fmt.sequences.get().period_key, 'ALL')

    def test_yearly_period_requires_a_year_on_create_update_and_copy(self):
        yearly = {'type': 'sequence'}
        created = self.web.post('/api/v1/formats/', {
            'name': 'Yearless', 'code': 'YEARLESS', 'sequence_reset_period': 'yearly', 'segments_config': [yearly],
        }, format='json')
        self.assertEqual(created.status_code, 400)
        self.assertIn('segments_config', created.data['error']['details'])
        for pattern in ('MM', 'DD', 'WW', 'Q'):
            with self.subTest(pattern=pattern):
                result = self.web.patch(self.url, {'sequence_reset_period': 'yearly', 'segments_config': [
                    {'type': 'date', 'config': {'format': pattern}}, yearly,
                ]}, format='json')
                self.assertEqual(result.status_code, 400)
        self.fmt.sequence_reset_period = 'yearly'
        self.fmt.segments_config = [yearly]
        self.fmt.status = 'draft'
        self.fmt.save()
        self.assertEqual(self.web.post(self.url + 'activate/').status_code, 400)
        self.assertEqual(self.web.patch(self.url, {'status': 'active'}).status_code, 400)
        self.assertEqual(self.web.post(self.url + 'duplicate/').status_code, 400)
        self.assertEqual(DocumentFormat.objects.count(), 1)

    def test_yearly_period_accepts_all_year_patterns_and_rejects_conflicting_period(self):
        for pattern in (None, 'YYYY', 'YY', 'YYYYMMDD', 'DDMMYYYY', 'YYYYMM'):
            with self.subTest(pattern=pattern):
                date = {'type': 'date'}
                if pattern:
                    date['config'] = {'format': pattern}
                result = self.web.patch(self.url, {'segments_config': [date, {'type': 'sequence'}], 'sequence_reset_period': 'yearly'},
                                        format='json')
                self.assertEqual(result.data['data']['sequence_reset_period'], 'yearly')
        self.assertEqual(self.web.patch(self.url, {'segments_config': [
            {'type': 'date'}, {'type': 'sequence'},
        ]}, format='json').status_code, 200)
        conflict = self.web.patch(self.url, {'sequence_reset_period': 'monthly'}, format='json')
        self.assertEqual(conflict.status_code, 400)
        self.assertIn('segments_config', conflict.data['error']['details'])

    def test_switching_periods_resumes_after_previous_issues_in_both_directions(self):
        plain = [{'type': 'date'}, {'type': 'sequence'}]
        yearly = [{'type': 'date'}, {'type': 'sequence'}]
        self.fmt.segments_config = plain
        self.fmt.save()
        with patch('django.utils.timezone.now', return_value=datetime(2026, 6, 1, tzinfo=timezone.utc)):
            self.fmt.get_generator().bulk_generate(5)
            self.assertEqual(self.web.patch(self.url, {'segments_config': yearly, 'sequence_reset_period': 'yearly'}, format='json').status_code, 200)
            batch = self.web.post(self.url + 'generate/', {'count': 5}, format='json')
            self.assertEqual(batch.status_code, 200)
            self.assertEqual([doc['sequence_value'] for doc in batch.data['data']], [6, 7, 8, 9, 10])
            result = self.web.patch(self.url, {
                'segments_config': plain, 'sequence_reset_period': 'never',
            }, format='json')
            self.assertEqual(result.data['data']['current_sequence'], 10)
            doc = self.web.post(self.url + 'generate/', {}, format='json')
            self.assertEqual(doc.data['data']['document_number'], '20260011')

    def test_switch_to_yearly_does_not_carry_previous_local_year(self):
        self.fmt.segments_config = [{'type': 'date'}, {'type': 'sequence'}]
        self.fmt.save()
        with patch('django.utils.timezone.now', return_value=datetime(2026, 12, 31, 20, tzinfo=timezone.utc)):
            self.fmt.get_generator().bulk_generate(5)
        with patch('django.utils.timezone.now', return_value=datetime(2026, 12, 31, 21, tzinfo=timezone.utc)):
            result = self.web.patch(self.url, {
                'segments_config': [{'type': 'date'}, {'type': 'sequence'}], 'sequence_reset_period': 'yearly',
            }, format='json')
            self.assertEqual(result.status_code, 200)
            doc = self.web.post(self.url + 'generate/', {}, format='json')
            self.assertEqual(doc.data['data']['document_number'], '20270001')

    def test_period_switch_preserves_higher_counter_and_unused_start(self):
        with patch('django.utils.timezone.now', return_value=datetime(2026, 6, 1, tzinfo=timezone.utc)):
            self.fmt.get_generator().generate()
            self.fmt.sequences.create(period_key='202606', current_value=10)
            monthly = self.web.patch(self.url, {
                'sequence_reset_period': 'monthly', 'segments_config': [
                    {'type': 'date', 'config': {'format': 'YYYYMM'}}, {'type': 'sequence'},
                ],
            }, format='json')
            self.assertEqual(monthly.data['data']['current_sequence'], 10)
            yearly = self.web.patch(self.url, {
                'segments_config': [{'type': 'date'}, {'type': 'sequence'}], 'sequence_reset_period': 'yearly',
                'sequence_start': 20,
            }, format='json')
            self.assertEqual(yearly.status_code, 200)
            doc = self.web.post(self.url + 'generate/', {}, format='json')
            self.assertEqual(doc.data['data']['document_number'], '20260020')

    def test_yearly_period_resets_at_local_new_year(self):
        result = self.web.patch(self.url, {'sequence_reset_period': 'yearly', 'segments_config': [
            {'type': 'date', 'config': {'format': 'YYYY'}},
            {'type': 'sequence', 'config': {'padding': 4}},
        ]}, format='json')
        self.assertEqual(result.data['data']['sequence_reset_period'], 'yearly')
        for hour, expected in [(20, '20260001'), (21, '20270001')]:
            with patch('django.utils.timezone.now', return_value=datetime(2026, 12, 31, hour, tzinfo=timezone.utc)):
                doc = self.web.post(self.url + 'generate/', {}, format='json')
                self.assertEqual(doc.data['data']['document_number'], expected)

    def test_statistics_follow_local_day_month_and_monday(self):
        # Monday 1 June 2026 at 01:00 in Istanbul.
        for hour in (19, 21, 22):
            with patch('django.utils.timezone.now', return_value=datetime(2026, 5, 31, hour, tzinfo=timezone.utc)):
                self.fmt.get_generator().generate()
                if hour == 22:
                    docs = self.web.get('/api/v1/documents/stats/').data['data']
                    formats = self.web.get('/api/v1/formats/stats/').data['data']
        self.assertEqual([docs[k] for k in ('today_count', 'this_week_count', 'this_month_count')], [2, 2, 2])
        self.assertEqual([formats[k] for k in ('today_documents', 'month_documents')], [2, 2])
        self.assertEqual(len(docs['activity']), 365)
        self.assertEqual([day['count'] for day in docs['activity'][-3:]], [0, 1, 2])
        self.assertEqual(str(docs['activity'][-1]['date']), '2026-06-01')
