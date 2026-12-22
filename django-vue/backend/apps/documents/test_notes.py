from io import BytesIO

from django.contrib.auth import get_user_model
from django.utils import timezone
from openpyxl import load_workbook
from rest_framework.test import APITestCase

from apps.core.models import AccessRole, Role, UserRole
from apps.formats.models import DocumentFormat
from apps.integrations.serializers import PrivateGeneratedDocumentSerializer
from .models import GeneratedDocument


class DocumentNoteTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.editor = get_user_model().objects.create_user('operator')
        UserRole.objects.create(user=cls.editor, role=Role.OPERATOR)
        cls.doc = GeneratedDocument.objects.create(
            format=DocumentFormat.objects.create(code='DOC', name='Document'),
            document_number='DOC-1', sequence_value=1, generated_at=timezone.now(),
        )
        cls.url = f'/api/v1/documents/{cls.doc.pk}/'

    def setUp(self):
        self.client.force_authenticate(self.editor)

    def save(self, note, revision):
        return self.client.patch(self.url + 'note/', {'note': note, 'expected_revision': revision}, format='json')

    def test_shared_note_is_versioned_independently_from_status(self):
        data = self.client.get(self.url).data['data']
        self.assertEqual(data['note'], '')
        self.assertEqual(data['note_revision'], 0)
        self.assertIsNone(data['note_updated_at'])
        self.assertIsNone(data['note_updated_by_username'])
        prefix = '  <b>Not</b>\n'
        note = prefix + '🌍' * (2000 - len(prefix))
        saved = self.save(note, 0)
        self.assertEqual(saved.status_code, 200)
        self.assertEqual(saved.data['data']['note'], note)
        self.assertEqual(saved.data['data']['note_updated_by_username'], 'operator')
        self.assertTrue(saved.data['data']['note_updated_at'])
        self.doc.mark_used()
        self.assertEqual(self.save('stale', 0).status_code, 409)
        current = self.client.get(self.url).data['data']
        self.assertEqual(current['status'], 'used')
        self.assertEqual(current['note'], note)
        self.assertEqual(current['note_revision'], 1)
        self.assertEqual(self.save('', 1).data['data']['note_revision'], 2)
        self.assertEqual(self.client.get(self.url).data['data']['note'], '')
        self.assertEqual(self.save('stale', 0).status_code, 409)

    def test_read_and_write_grants(self):
        self.assertEqual(self.save('shared', 0).status_code, 200)
        for grant in ('documents.view', 'numbers.status', 'numbers.cancel'):
            AccessRole.objects.filter(pk=Role.OPERATOR).update(permissions=[grant])
            detail = self.client.get(self.url)
            if grant == 'documents.view':
                self.assertEqual(detail.data['data']['note'], 'shared')
            else:
                self.assertEqual(detail.status_code, 403)
            self.assertEqual(self.save('forbidden', 1).status_code, 403)

    def test_invalid_edits_do_not_write(self):
        for note, revision in [('x' * 2001, 0), (12, 0), (None, 0), ('n', -1), ('n', None), ('n', False)]:
            self.assertEqual(self.save(note, revision).status_code, 400)
        for payload in [{'note': 'n'}, {'expected_revision': 0}, {'note': 'n', 'expected_revision': 0, 'status': 'used'}]:
            self.assertEqual(self.client.patch(self.url + 'note/', payload, format='json').status_code, 400)
        self.assertEqual(self.client.get(self.url).data['data']['note_revision'], 0)

    def test_excluded_from_logs_list_integration_and_excel(self):
        with self.assertLogs('apps.core.middleware', level='INFO') as logs:
            self.assertEqual(self.save('internal-note', 0).status_code, 200)
        self.assertNotIn('internal-note', str(logs.output))
        self.doc.refresh_from_db()
        listing = self.client.get('/api/v1/documents/').data['data'][0]
        for data in [PrivateGeneratedDocumentSerializer(self.doc).data, listing]:
            self.assertFalse(any(key.startswith('note') for key in data))
        response = self.client.get('/api/v1/documents/export/')
        sheet = load_workbook(BytesIO(b''.join(response.streaming_content))).active
        self.assertTrue(response.closed)
        self.assertNotIn('internal-note', str(list(sheet.values)))
