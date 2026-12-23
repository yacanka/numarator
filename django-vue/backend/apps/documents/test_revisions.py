from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Barrier
from unittest.mock import patch
from uuid import uuid4

from django.contrib.auth import get_user_model
from django.db import close_old_connections, transaction
from django.test import TransactionTestCase
from django.utils import timezone
from rest_framework.test import APIClient, APITestCase

from apps.core.models import AccessRole, Role, UserRole
from apps.formats.models import DocumentFormat
from apps.integrations.models import ApiCredential
from .models import DocumentAttachment, DocumentStatus, GeneratedDocument


BASE = '/api/v1/documents/'


def sequence_format():
    return DocumentFormat.objects.create(
        code='DOC', name='Document', status='active',
        segments_config=[{'type': 'sequence', 'config': {'padding': 3}}],
    )


class RevisionTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.operator = get_user_model().objects.create_user('operator')
        UserRole.objects.create(user=cls.operator, role=Role.OPERATOR)
        cls.admin = get_user_model().objects.create_user('admin', is_staff=True)
        cls.fmt = sequence_format()
        credential, _ = ApiCredential.issue(owner=cls.admin, name='ERP')
        cls.doc = cls.fmt.get_generator().generate(
            user=cls.admin, source_credential=credential, context_data={'dept': 'A'},
            metadata={'source': 'external'}, external_reference='REF',
        )
        cls.url = f'{BASE}{cls.doc.pk}/'

    def setUp(self):
        self.client.force_authenticate(self.operator)

    def rename(self, name, version):
        return self.client.patch(self.url + 'name/', {
            'document_name': name, 'expected_revision': version,
        }, format='json')

    def revise(self, pk):
        response = self.client.post(f'{BASE}{pk}/revise/', {}, format='json')
        self.assertEqual(response.status_code, 201, response.content)
        return response.data['data']

    def test_name_can_be_found_and_cleared_without_overwriting_a_concurrent_edit(self):
        self.assertEqual(self.client.get(self.url).data['data']['document_name'], '')
        title = 'Title' + '🌍' * 195
        self.assertEqual(self.rename('  ' + title + '  ', 0).data['data'],
                         {'document_name': title, 'name_revision': 1})
        self.assertEqual(self.rename('conflict', 0).status_code, 409)
        self.assertEqual(self.client.get(BASE, {'search': 'title'}).data['data'][0]['document_name'], title)
        self.assertEqual(self.rename('', 1).data['data'], {'document_name': '', 'name_revision': 2})
        self.assertEqual(self.client.get(BASE, {'search': 'title'}).data['data'], [])

    def test_untrusted_fields_and_invalid_names_are_rejected(self):
        for name, revision in [('x' * 201, 0), (None, 0), (1, 0), ('x\ny', 0), ('x\0', 0),
                               ('x', -1), ('x', False), ('x', '0')]:
            with self.subTest(name=name, revision=revision):
                self.assertEqual(self.rename(name, revision).status_code, 400)
        self.assertEqual(self.client.patch(self.url + 'name/', {
            'document_name': 'x', 'expected_revision': 0, 'status': 'used',
        }, format='json').status_code, 400)
        self.assertEqual(self.client.post(self.url + 'revise/', {'revision_number': 6}, format='json').status_code, 400)
        self.assertEqual(GeneratedDocument.objects.count(), 1)

    def test_permissions_require_read_and_the_correct_write_grant(self):
        for grants, rename, revise, read in [
            (['numbers.generate', 'numbers.status'], 403, 403, 403),
            (['documents.view'], 403, 403, 200),
            (['documents.view', 'numbers.status'], 200, 403, 200),
            (['documents.view', 'numbers.generate'], 403, 201, 200),
        ]:
            AccessRole.objects.filter(pk=Role.OPERATOR).update(permissions=grants)
            self.assertEqual(self.client.get(self.url + 'revisions/').status_code, read)
            self.assertEqual(self.rename('Test', 0).status_code, rename)
            self.assertEqual(self.client.post(self.url + 'revise/').status_code, revise)

    def test_revisions_keep_origin_data_but_have_independent_users_notes_and_attachments(self):
        self.doc.mark_used()
        self.doc.note = 'private'
        self.doc.save(update_fields=['note'])
        DocumentAttachment.objects.create(document=self.doc, original_name='test.txt', relative_path='test.txt', size=1)
        self.rename('Başlık', 0)
        second = self.revise(self.doc.pk)
        self.assertEqual(second['revision_number'], 2)
        self.assertTrue(second['is_latest'])
        self.assertEqual(second['document_name'], 'Başlık')
        self.assertEqual(second['name_revision'], 0)
        self.assertEqual(second['generated_by'], self.operator.pk)
        self.assertEqual(second['sequence_value'], self.doc.sequence_value)
        self.assertEqual(second['document_number'], self.doc.document_number)
        self.assertEqual(second['status'], 'used')
        copied = GeneratedDocument.objects.get(pk=second['id'])
        self.assertEqual(copied.used_at, self.doc.used_at)
        self.assertEqual(copied.context_data, self.doc.context_data)
        self.assertEqual(copied.external_reference, self.doc.external_reference)
        self.assertEqual(copied.metadata, self.doc.metadata)
        self.assertIsNone(copied.source_credential_id)
        self.assertEqual(copied.note, '')
        self.assertFalse(copied.attachments.exists())
        self.assertEqual(self.client.post(self.url + 'revise/').status_code, 409)
        third = self.revise(copied.pk)
        rows = self.client.get(self.url + 'revisions/').data['data']
        self.assertEqual([(d['revision_number'], d['is_latest']) for d in rows], [(3, True), (2, False), (1, False)])
        self.assertNotIn('note', rows[-1])
        self.assertEqual(self.client.get(self.url).data['data']['note'], 'private')
        self.assertEqual(self.doc.attachments.count(), 1)
        self.assertEqual(self.client.get(BASE + 'validate/', {'number': '001'}).data['data']['document']['id'],
                         third['id'])
        self.assertEqual(self.fmt.get_generator().generate().document_number, '002')

    def test_custom_status_is_kept_cancelled_source_is_rejected(self):
        custom = DocumentStatus.objects.create(code='custom_123456789abc', name='Onay', color='#112233')
        self.doc.change_status(custom.pk)
        second = self.revise(self.doc.pk)
        self.assertEqual(second['status'], custom.pk)
        GeneratedDocument.objects.get(pk=second['id']).cancel()
        self.assertEqual(self.client.post(f"{BASE}{second['id']}/revise/").status_code, 409)
        self.assertTrue(GeneratedDocument.objects.get(pk=second['id']).is_latest)

    def test_historical_revisions_are_new_activity_and_do_not_consume_sequences(self):
        self.client.force_authenticate(self.admin)
        upload = {'rows': [{'number': '002'}], 'request_id': str(uuid4()), 'format_id': str(self.fmt.pk)}
        self.assertEqual(self.client.post(BASE + 'historical/', upload, format='json').data['created'], 1)
        source = GeneratedDocument.objects.get(document_number='002')
        second = self.revise(source.pk)
        self.assertFalse(second['is_historical'])
        self.assertIsNone(second['sequence_value'])
        self.assertEqual(second['generated_by'], self.admin.pk)
        self.assertEqual(self.client.get(BASE + 'recent/', {'scope': 'mine'}).data['data'], [second])
        stats = self.client.get(BASE + 'stats/').data['data']
        self.assertEqual(stats['total_generated'], 3)
        self.assertEqual(stats['today_count'], 2)
        self.assertEqual(self.client.get('/api/v1/analytics/').data['total'], 2)
        self.assertEqual(self.fmt.get_generator().generate().document_number, '003')
        upload['request_id'] = str(uuid4())
        self.assertEqual(self.client.post(BASE + 'historical/', upload, format='json').data['created'], 0)

    def test_changing_period_ignores_revisions_of_older_numbers(self):
        GeneratedDocument.objects.filter(pk=self.doc.pk).update(generated_at=timezone.now() - timedelta(days=2))
        self.revise(self.doc.pk)
        self.fmt.sequence_reset_period = 'daily'
        with transaction.atomic():
            self.fmt.get_generator().resume_current_period()
        self.assertEqual(self.fmt.sequences.count(), 1)

    def test_failed_insert_leaves_the_previous_revision_current(self):
        with patch.object(GeneratedDocument.objects, 'create', side_effect=RuntimeError('storage')):
            with self.assertRaises(RuntimeError):
                self.doc.create_revision(self.operator)
        self.doc.refresh_from_db()
        self.assertTrue(self.doc.is_latest)
        self.assertEqual(GeneratedDocument.objects.count(), 1)


class RevisionRaceTests(TransactionTestCase):
    def test_concurrent_revisions_of_one_source_create_one_successor(self):
        actor = get_user_model().objects.create_user('operator', is_staff=True)
        doc = sequence_format().get_generator().generate(user=actor)
        barrier = Barrier(2)

        def submit():
            client = APIClient()
            client.force_authenticate(actor)
            try:
                barrier.wait(timeout=10)
                return client.post(f'{BASE}{doc.pk}/revise/').status_code
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = [pool.submit(submit) for _ in range(2)]
        self.assertEqual(sorted(task.result() for task in results), [201, 409])
        self.assertEqual(GeneratedDocument.objects.count(), 2)
        self.assertEqual(GeneratedDocument.objects.get(is_latest=True).revision_number, 2)
