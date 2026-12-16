from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from zipfile import ZipFile

from asgiref.testing import ApplicationCommunicator
from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase
from django.utils import timezone
from PIL import Image
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import AccessToken

from apps.formats.models import DocumentFormat, FormatCategory
from .models import DocumentAttachment, GeneratedDocument


PDF = b'%PDF-1.4\n%%EOF\n'


class DocumentAttachmentTests(TestCase):
    def setUp(self):
        storage = TemporaryDirectory()
        self.addCleanup(storage.cleanup)
        self.root = Path(storage.name)
        self.enterContext(self.settings(DOCUMENT_STORAGE_ROOT=self.root))
        self.user = get_user_model().objects.create_user('manager', is_staff=True)
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.fmt = DocumentFormat.objects.create(
            category=FormatCategory.objects.create(name='İdari', code='ADMIN'),
            name='Raporlar', code='REPORT', description='İç raporlar',
        )
        self.doc = self.make_document('R-001', 1)
        self.url = f'/api/v1/documents/{self.doc.pk}/'
        self.files = self.url + 'attachments/'

    def make_document(self, number, sequence):
        return GeneratedDocument.objects.create(
            format=self.fmt, sequence_value=sequence, document_number=number, generated_at=timezone.now(),
        )

    def upload(self, name='başvuru.pdf', body=PDF, url=None):
        return self.client.post(url or self.files, {'file': SimpleUploadedFile(name, body)}, format='multipart')

    def test_details_and_private_storage(self):
        other = self.make_document('R-002', 2)
        data = self.client.get(self.url).data['data']
        self.assertEqual((data['category_name'], data['format_description'], data['format_total']),
                         ('İdari', 'İç raporlar', 2))
        uploaded = self.upload()
        self.assertEqual(uploaded.status_code, 201, uploaded.data)
        stored = DocumentAttachment.objects.get()
        path = self.root / stored.relative_path
        self.assertEqual(path.parent, self.root / 'İdari' / 'Raporlar' / 'R-001')
        self.assertEqual(path.read_bytes(), PDF)
        listing = self.client.get(self.files).data['data']
        self.assertEqual(listing, [uploaded.data['data']])
        self.assertNotIn('relative_path', listing[0])
        self.assertEqual(listing[0]['original_name'], 'başvuru.pdf')
        self.assertEqual(listing[0]['uploaded_by_username'], 'manager')
        suffix = f'attachments/{stored.pk}/download/'
        response = self.client.get(self.url + suffix)
        self.assertEqual(b''.join(response.streaming_content), PDF)
        self.assertIn('attachment', response['Content-Disposition'])
        self.assertIn('no-store', response['Cache-Control'])
        self.assertEqual(self.client.get(f'/api/v1/documents/{other.pk}/' + suffix).status_code, 404)
        self.fmt.name = 'Yeni isim'
        self.fmt.save()
        self.assertEqual(self.upload().status_code, 201)
        self.assertEqual(len(list(path.parent.iterdir())), 2)

    def test_viewer_and_anonymous_cannot_access_private_files(self):
        self.upload()
        download = self.files + f'{DocumentAttachment.objects.get().pk}/download/'
        for actor in [get_user_model().objects.create_user('viewer'), None]:
            self.client.force_authenticate(actor)
            for response in (self.client.get(self.files), self.upload(), self.client.get(download)):
                self.assertIn(response.status_code, (401, 403))
        self.assertEqual(DocumentAttachment.objects.count(), 1)

    def test_cookie_authenticated_multipart_upload_requires_csrf_and_preserves_bytes(self):
        self.client = APIClient(enforce_csrf_checks=True)
        self.client.cookies[settings.AUTH_ACCESS_COOKIE_NAME] = str(AccessToken.for_user(self.user))
        self.assertEqual(self.upload().status_code, 403)
        self.client.get('/api/v1/auth/csrf/')
        self.client.credentials(HTTP_X_CSRFTOKEN=self.client.cookies[settings.CSRF_COOKIE_NAME].value)
        # Exercise the disk-backed multipart parser used by larger files.
        with self.settings(FILE_UPLOAD_MAX_MEMORY_SIZE=1):
            response = self.upload()
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual((self.root / DocumentAttachment.objects.get().relative_path).read_bytes(), PDF)

    def test_types_and_limits(self):
        for name, content in [('fake.pdf', b'wrong'), ('image.jpg', PDF), ('a.exe', PDF),
                              ('b.docx', b'PK\x03\x04bad'), ('a.pdf', b'')]:
            with self.subTest(name=name):
                self.assertEqual(self.upload(name, content).status_code, 400)
        with patch('apps.documents.attachment_storage.MAX_UPLOAD_BYTES', 2):
            self.assertEqual(self.upload().status_code, 400)
        files = [SimpleUploadedFile('file.pdf', PDF) for _ in range(2)]
        self.assertEqual(self.client.post(self.files, {'file': files}, format='multipart').status_code, 400)
        self.assertFalse(DocumentAttachment.objects.exists())
        image = BytesIO()
        Image.new('RGB', (1, 1)).save(image, format='PNG')
        self.assertEqual(self.upload('photo.PNG', image.getvalue()).status_code, 201)
        office = BytesIO()
        with ZipFile(office, 'w') as archive:
            archive.writestr('[Content_Types].xml', b'<Types/>')
            archive.writestr('word/document.xml', b'<document/>')
        self.assertEqual(self.upload('word.docx', office.getvalue()).status_code, 201)
        self.assertEqual(self.upload('excel.xlsx', office.getvalue()).status_code, 400)

    def test_unsafe_names_and_malicious_storage_paths(self):
        self.doc.document_number = '../NUL:99\\A'
        self.doc.save()
        self.fmt.category = None
        self.fmt.save()
        self.assertEqual(self.upload().status_code, 201)
        record = DocumentAttachment.objects.get()
        path = self.root / record.relative_path
        self.assertEqual(path.parents[2], self.root / 'Kategorisiz')
        self.assertTrue(path.resolve().is_relative_to(self.root.resolve()))
        self.assertTrue(path.is_file())
        record.relative_path = '../out/folder/doc.pdf'
        record.save()
        self.assertEqual(self.client.get(self.files + f'{record.pk}/download/').status_code, 503)
        self.assertEqual(self.upload().status_code, 503)
        with self.settings(MEDIA_ROOT=self.root):
            other = self.make_document('R-002', 2)
            self.assertEqual(self.upload(url=f'/api/v1/documents/{other.pk}/attachments/').status_code, 503)

    def test_save_failure_does_not_leave_a_file(self):
        with patch.object(DocumentAttachment, 'save', side_effect=OSError('storage failure')):
            self.assertEqual(self.upload().status_code, 503)
        self.assertFalse(DocumentAttachment.objects.exists())
        self.assertFalse(list(self.root.rglob('*.pdf')))

    async def test_native_server_bounds_streamed_request_before_parsing(self):
        from config import native_asgi

        request = ApplicationCommunicator(native_asgi.application, {'type': 'http', 'path': self.files})
        with patch.object(native_asgi, 'MAX_UPLOAD_REQUEST', 4):
            await request.send_input({'type': 'http.request', 'body': b'1234', 'more_body': True})
            await request.send_input({'type': 'http.request', 'body': b'5', 'more_body': False})
            self.assertEqual((await request.receive_output())['status'], 413)
            self.assertEqual((await request.receive_output())['type'], 'http.response.body')
            await request.wait()
