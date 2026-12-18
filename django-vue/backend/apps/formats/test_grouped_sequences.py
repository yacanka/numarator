from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from threading import Barrier
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.db import connections
from django.test import TestCase, TransactionTestCase, override_settings
from rest_framework.test import APIClient

from apps.integrations.models import ApiCredential
from .models import DocumentFormat


def choice(key, grouped=True, codes=('A', 'B')):
    return {'type': 'select', 'config': {
        'key': key, 'group_sequence': grouped,
        'options': [{'label': code, 'code': code} for code in codes],
    }}


sequence = {'type': 'sequence'}


@override_settings(TIME_ZONE='Europe/Istanbul')
class GroupedSequencesTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.user = get_user_model().objects.create_user('operator', is_staff=True)
        self.client.force_authenticate(self.user)
        self.fmt = DocumentFormat.objects.create(
            name='Orders', code='ORDER', status='active', segments_config=[sequence])
        self.url = f'/api/v1/formats/{self.fmt.pk}/'

    def edit(self, segments, status=200, **settings):
        response = self.client.patch(self.url, {'segments_config': segments, **settings}, format='json')
        self.assertEqual(response.status_code, status, response.data)
        return response.data

    def issue(self, project, count=1, **fields):
        response = self.client.post(self.url + 'generate/', {
            'context_data': {'project': project, **fields}, 'count': count,
        }, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        docs = response.data['data']
        return [doc['document_number'] for doc in (docs if count > 1 else [docs])]

    def test_only_marked_codes_partition_the_batch_and_order_does_not_matter(self):
        project, unit, office = choice('project'), choice('unit'), choice('office', False)
        self.edit([project, unit, office, sequence], sequence_start=100, sequence_step=5)
        self.assertEqual(self.issue('A', 2, unit='B', office='A'), ['ABA0100', 'ABA0105'])
        self.assertEqual(self.issue('A', unit='A', office='A'), ['AAA0100'])
        self.assertEqual(self.issue('B', unit='B', office='A'), ['BBA0100'])
        self.assertEqual(self.issue('A', unit='B', office='B'), ['ABB0110'])
        self.edit([unit, project, office, sequence])
        self.assertEqual(self.issue('A', unit='B', office='A'), ['BAA0115'])
        self.assertIsNone(self.client.get(self.url).data['current_sequence'])
        self.assertEqual(self.fmt.sequences.count(), 3)

    def test_group_definition_is_locked_only_after_success_and_copy_is_editable(self):
        project = choice('project')
        self.edit([project, sequence])
        self.assertEqual(self.client.get(self.url + 'preview/', {'project': 'A'}).status_code, 200)
        self.assertEqual(self.client.post(self.url + 'generate/', {}, format='json').status_code, 400)
        self.edit([sequence])
        self.edit([project, sequence])
        self.assertEqual(self.issue('A'), ['A0001'])
        for fields in ([sequence], [choice('project', False), sequence], [choice('other'), sequence],
                       [project, choice('unit'), sequence], [project]):
            self.edit(fields, 409)
        self.edit([choice('project', codes=('B', 'C')), sequence])
        self.assertEqual(self.issue('C'), ['C0001'])
        self.edit([project, sequence])
        self.assertEqual(self.issue('A'), ['A0002'])
        copy = self.client.post(self.url + 'duplicate/').data['data']
        self.assertEqual(copy['total_generated'], 0)
        self.assertTrue(copy['segments_config'][0]['config']['group_sequence'])
        self.url = f"/api/v1/formats/{copy['id']}/"
        self.edit([sequence])

    def test_legacy_format_without_project_cannot_be_regrouped(self):
        self.fmt.get_generator().generate()
        self.edit([choice('project'), sequence], 409)
        self.edit([choice('project', False), sequence])
        self.assertEqual(self.issue('A'), ['A0002'])

    def test_grouping_requires_a_sequence_and_a_boolean_on_select_only(self):
        self.edit([choice('project')], 400)
        self.edit([choice('project', 'false'), sequence], 400)
        self.edit([{'type': 'sequence', 'config': {'group_sequence': True}}], 400)

    def test_period_changes_preserve_per_group_maxima_even_for_removed_codes(self):
        fields = [{'type': 'date'}, choice('project'), sequence]
        with patch('django.utils.timezone.now', return_value=datetime(2026, 12, 31, 20, tzinfo=timezone.utc)):
            self.edit(fields, sequence_reset_period='yearly')
            self.issue('A', 3)
            self.issue('B')
        with patch('django.utils.timezone.now', return_value=datetime(2026, 12, 31, 21, tzinfo=timezone.utc)):
            self.assertEqual(self.issue('A'), ['2027A0001'])
            self.edit([fields[0], choice('project', codes=('B',)), sequence], sequence_reset_period='never')
            self.edit(fields)
            self.assertEqual(self.issue('A'), ['2027A0004'])
            self.assertEqual(self.issue('B'), ['2027B0002'])

    def test_private_generation_is_grouped_and_idempotent(self):
        self.edit([choice('project'), sequence])
        _, token = ApiCredential.issue(owner=self.user, name='Orders', scopes=['numbers:generate', 'formats:read'])
        api = APIClient()
        api.credentials(HTTP_X_API_KEY=token)
        contract = api.get('/api/private/v1/formats/ORDER/').data['data']['required_context']
        self.assertTrue(contract[0]['group_sequence'])
        for key, project, expected in [('first', 'A', 'A0001'), ('first', 'A', 'A0001'), ('second', 'B', 'B0001')]:
            result = api.post('/api/private/v1/numbers/', {'format_code': 'ORDER', 'context_data': {'project': project}},
                              format='json', HTTP_IDEMPOTENCY_KEY=key)
            self.assertEqual(result.data['data']['document_number'], expected)
        self.assertEqual(self.issue('A'), ['A0002'])

    @patch('django.utils.timezone.now', return_value=datetime(2026, 6, 1, tzinfo=timezone.utc))
    def test_new_start_applies_only_to_groups_without_issues_in_target_period(self, _now):
        fields = [{'type': 'date'}, choice('project'), sequence]
        self.edit(fields)
        self.issue('A')
        self.edit(fields, sequence_start=50, sequence_reset_period='yearly')
        self.assertEqual(self.issue('A'), ['2026A0002'])
        self.assertEqual(self.issue('B'), ['2026B0050'])
        self.edit(fields, sequence_reset_period='never')
        self.assertEqual(self.issue('A'), ['2026A0003'])
        self.assertEqual(self.issue('B'), ['2026B0051'])

    def test_cancelled_document_still_locks_grouping(self):
        self.edit([choice('project'), sequence])
        self.issue('A')
        self.fmt.generated_documents.update(status='cancelled')
        self.edit([sequence], 409)


class GroupedBatchTests(TransactionTestCase):
    def test_concurrent_issues_share_only_their_own_group(self):
        fmt = DocumentFormat.objects.create(name='Orders', code='ORDER', status='active',
                                            segments_config=[choice('project'), sequence])
        barrier = Barrier(4)

        def batch(code):
            try:
                barrier.wait(timeout=10)
                return [d.document_number for d in fmt.get_generator().bulk_generate(2, {'project': code})]
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(batch, 'ABAB'))
        self.assertEqual(sorted(doc for batch_docs in results for doc in batch_docs),
                         [f'{code}{n:04}' for code in 'AB' for n in range(1, 5)])
