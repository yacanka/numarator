from io import BytesIO

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone
from openpyxl import load_workbook
from rest_framework.test import APIClient

from apps.core.models import AccessRole, Role, UserRole
from apps.formats.models import DocumentFormat
from .models import DocumentStatus, GeneratedDocument


class StatusCatalogTests(TestCase):
    statuses = '/api/v1/document-statuses/'
    documents = '/api/v1/documents/'

    @classmethod
    def setUpTestData(cls):
        cls.manager = get_user_model().objects.create_user('manager')
        UserRole.objects.create(user=cls.manager, role=Role.FORMAT_MANAGER)
        cls.fmt = DocumentFormat.objects.create(name='Giden', code='DOC')
        cls.doc = GeneratedDocument.objects.create(format=cls.fmt, document_number='DOC-1', sequence_value=1,
                                                   generated_at=timezone.now())

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.manager)
        self.change_url = f'{self.documents}{self.doc.pk}/status/'

    def create_status(self, name='Beklemede'):
        response = self.client.post(self.statuses, {
            'code': 'active', 'name': name, 'system': True, 'color': '#218485', 'order': 7,
        }, format='json')
        self.assertEqual(response.status_code, 201)
        entry = response.data['data']
        self.assertFalse(entry['system'])
        self.assertRegex(entry['code'], r'^custom_[0-9a-f]{12}$')
        return entry['code']

    def test_builtins_are_renamable_but_preserve_codes_and_validity(self):
        initial = self.client.get(self.statuses).data['data']
        self.assertEqual([s['code'] for s in initial], ['active', 'used', 'cancelled', 'expired'])
        self.assertTrue(all(s['system'] for s in initial))
        self.assertEqual(initial[0]['document_count'], 1)
        url = self.statuses + 'active/'
        payload = {**initial[0], 'name': 'Açık', 'code': 'bad', 'color': '#0a0b0c', 'system': False}
        changed = self.client.put(url, payload, format='json')
        self.assertEqual(changed.status_code, 200)
        self.assertEqual(changed.data['data'], {**initial[0], 'name': 'Açık', 'color': '#0a0b0c', 'revision': 2})
        self.assertEqual(self.client.put(url, payload, format='json').status_code, 409)
        self.assertEqual(self.client.delete(url, {'revision': 2}, format='json').status_code, 400)
        self.doc.refresh_from_db()
        self.assertTrue(self.doc.is_valid)
        self.assertEqual(self.doc.get_status_display(), 'Açık')

    def test_filters_validation_and_export_follow_dynamic_labels(self):
        code = self.create_status()
        self.doc.cancel('İptal')
        response = self.client.patch(self.change_url, {'status': code, 'expected_status': 'cancelled'}, format='json')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['data']['status'], code)
        self.doc.refresh_from_db()
        self.assertIsNone(self.doc.used_at)
        self.assertIsNone(self.doc.cancelled_at)
        self.assertEqual(self.doc.cancellation_reason, '')
        self.assertFalse(self.client.get(self.documents + 'validate/?number=DOC-1').data['data']['valid'])
        self.assertEqual(len(self.client.get(self.documents, {'status': code}).data['data']), 1)
        self.assertFalse(self.client.get(self.documents, {'status': 'active'}).data['data'])
        edited = self.client.patch(self.statuses + code + '/', {
            'name': '=D1', 'color': '#abcd12', 'revision': 1,
        }, format='json')
        self.assertEqual(edited.data['data']['document_count'], 1)
        self.client.force_authenticate(get_user_model().objects.create_user('admin', is_staff=True))
        with self.assertNumQueries(1):
            result = self.client.get(self.documents + 'export/', {'status': code})
            self.assertEqual(result.status_code, 200)
        sheet = load_workbook(BytesIO(b''.join(result.streaming_content))).active
        self.assertTrue(result.closed)
        self.assertIn('=D1', sheet['A3'].value)
        self.assertEqual(sheet['E5'].value, '=D1')
        self.assertEqual(sheet['E5'].data_type, 's')
        self.assertEqual(sheet['E5'].fill.fgColor.rgb[-6:].lower(), 'abcd12')

    def test_bulk_status_and_atomic_transfer_beyond_interactive_limit(self):
        code = self.create_status()
        url = self.statuses + code + '/'
        payload = {'status': code, 'documents': [{'id': self.doc.pk, 'expected_status': 'active'}]}
        updated = self.client.patch(self.documents + 'bulk-status/', payload, format='json')
        self.assertEqual(updated.status_code, 200)
        self.assertEqual(updated.data['data'][0]['status'], code)
        GeneratedDocument.objects.bulk_create([
            GeneratedDocument(format=self.fmt, document_number=f'DOC-{n}', sequence_value=n,
                              generated_at=timezone.now(), status=code)
            for n in range(2, 102)
        ])
        transfer = {'replacement': 'cancelled', 'revision': 1, 'reason': 'Toplu', 'expected_document_count': 101}
        for invalid, expected in [
            ({'revision': 1}, 409), ({**transfer, 'replacement': code}, 400),
            ({**transfer, 'replacement': 'missing'}, 400), ({**transfer, 'revision': 3}, 409),
            ({**transfer, 'expected_document_count': 100}, 409),
        ]:
            with self.subTest(invalid=invalid):
                self.assertEqual(self.client.delete(url, invalid, format='json').status_code, expected)
                self.assertEqual(GeneratedDocument.objects.filter(status=code).count(), 101)
        self.assertEqual(self.client.delete(url, transfer, format='json').status_code, 204)
        self.assertFalse(DocumentStatus.objects.filter(pk=code).exists())
        cancelled = GeneratedDocument.objects.filter(status='cancelled', cancellation_reason='Toplu',
                                                      used_at=None, cancelled_at__isnull=False)
        self.assertEqual(cancelled.count(), 101)
        self.assertEqual(self.client.patch(self.change_url, {'status': code}, format='json').status_code, 400)
        self.assertEqual(self.client.patch(self.documents + 'bulk-status/', payload, format='json').status_code, 400)

    def test_custom_transfer_targets_and_deleting_unused_status(self):
        current = self.create_status()
        next_code = self.create_status('İnceleniyor')
        self.doc.change_status(current)
        for source, target in [(current, next_code), (next_code, 'used')]:
            response = self.client.delete(self.statuses + source + '/',
                                          {'revision': 1, 'replacement': target}, format='json')
            self.assertEqual(response.status_code, 204)
            self.doc.refresh_from_db()
            self.assertEqual(self.doc.status, target)
            self.assertEqual(self.doc.used_at is not None, target == 'used')
        unused = self.create_status()
        self.assertEqual(self.client.delete(self.statuses + unused + '/', {'revision': 1}, format='json').status_code, 204)

    def test_management_does_not_grant_cancel_or_assignment_rights(self):
        code = self.create_status()
        self.doc.change_status(code)
        AccessRole.objects.filter(pk=Role.FORMAT_MANAGER).update(permissions=['categories.view', 'categories.manage'])
        for target in ('used', 'cancelled'):
            removed = self.client.delete(self.statuses + code + '/',
                                         {'revision': 1, 'replacement': target}, format='json')
            self.assertEqual(removed.status_code, 403)
        AccessRole.objects.filter(pk=Role.FORMAT_MANAGER).update(permissions=['documents.view', 'numbers.status'])
        self.assertEqual(self.client.get(self.statuses).status_code, 200)
        self.assertEqual(self.client.post(self.statuses, {'name': 'Test'}, format='json').status_code, 403)
        self.assertEqual(self.client.patch(self.change_url, {'status': 'cancelled'}, format='json').status_code, 403)
        self.assertEqual(self.client.patch(self.change_url, {'status': 'cancelled '}, format='json').status_code, 400)
        self.doc.refresh_from_db()
        self.assertEqual(self.doc.status, code)

    def test_invalid_definition_and_stale_revision(self):
        for payload in ({'name': '  '}, {'name': 'aktif'}, {'name': 'Test', 'order': -1},
                        {'name': 'Test', 'color': 'bad'}):
            self.assertEqual(self.client.post(self.statuses, payload, format='json').status_code, 400)
        code = self.create_status()
        self.assertEqual(self.client.patch(self.statuses + code + '/', {'name': 'Test'}, format='json').status_code, 400)
        self.assertEqual(self.client.delete(self.statuses + code + '/').status_code, 400)
