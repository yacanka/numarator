from datetime import timedelta
from io import BytesIO

from django.contrib.auth import get_user_model
from django.utils import timezone
from openpyxl import load_workbook
from rest_framework.test import APITestCase

from apps.core.models import AccessRole, Role, UserRole
from apps.formats.models import DocumentFormat
from apps.integrations.models import ApiCredential
from .models import GeneratedDocument


class RecentDocumentTests(APITestCase):
    url = '/api/v1/documents/'

    @classmethod
    def setUpTestData(cls):
        cls.owner = get_user_model().objects.create_user('operator')
        cls.other = get_user_model().objects.create_user('other')
        UserRole.objects.create(user=cls.owner, role=Role.OPERATOR)
        cls.fmt = DocumentFormat.objects.create(code='DOC', name='Document')
        cls.at = timezone.now()

    def setUp(self):
        self.client.force_authenticate(self.owner)

    def document(self, index, user, credential=None):
        GeneratedDocument.objects.create(
            format=self.fmt, document_number=f'DOC-{index}', sequence_value=index,
            generated_by=user, generated_at=self.at + timedelta(seconds=index),
            source_credential=credential,
        )

    def recent(self, scope):
        response = self.client.get(self.url + 'recent/', {'scope': scope, 'generated_by': self.other.pk})
        self.assertEqual(response.status_code, 200)
        self.assertIn('no-store', response['Cache-Control'])
        return [row['document_number'] for row in response.data['data']]

    def test_mine_uses_session_and_excludes_integrations_before_limit(self):
        self.assertEqual(self.recent('mine'), [])
        for index in range(1, 7):
            self.document(index, self.owner)
        credential, _ = ApiCredential.issue(owner=self.owner, name='Example')
        self.document(7, self.owner, credential)
        self.document(8, self.other)
        credential.revoke()
        self.assertEqual(self.recent('mine'), ['DOC-6', 'DOC-5', 'DOC-4', 'DOC-3', 'DOC-2'])
        self.assertEqual(self.recent('all'), ['DOC-8', 'DOC-7', 'DOC-6', 'DOC-5', 'DOC-4'])
        for params in ({}, {'scope': 'invalid'}):
            self.assertEqual(self.client.get(self.url + 'recent/', params).status_code, 400)

    def test_creators_are_distinct_minimal_and_limited_to_document_owners(self):
        get_user_model().objects.create_user('unused')
        self.document(1, self.owner)
        self.document(2, self.owner)
        self.document(3, None)
        self.document(4, self.other)
        self.assertEqual(self.client.get(self.url + 'creators/').data, {
            'success': True,
            'data': [{'id': user.id, 'username': user.username} for user in (self.owner, self.other)],
        })

    def test_list_and_export_include_integrations_for_selected_account(self):
        self.document(1, self.owner)
        self.document(2, self.other)
        credential, _ = ApiCredential.issue(owner=self.owner, name='Example')
        self.document(3, self.owner, credential)
        params = {'generated_by': self.owner.pk}
        entries = self.client.get(self.url, params).data['data']
        self.assertEqual([row['document_number'] for row in entries], ['DOC-3', 'DOC-1'])
        response = self.client.get(self.url + 'export/', params)
        sheet = load_workbook(BytesIO(b''.join(response.streaming_content))).active
        self.assertTrue(response.closed)
        self.assertEqual([row[0] for row in sheet.iter_rows(min_row=5, values_only=True)], ['DOC-3', 'DOC-1'])

    def test_both_grants_required_for_recent_but_only_documents_for_creators(self):
        for grant in ('documents.view', 'dashboard.view'):
            AccessRole.objects.filter(pk=Role.OPERATOR).update(permissions=[grant])
            self.assertEqual(self.client.get(self.url + 'recent/', {'scope': 'all'}).status_code, 403)
            response = self.client.get(self.url + 'creators/')
            self.assertEqual(response.status_code, 200 if grant == 'documents.view' else 403)
