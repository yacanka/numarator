from datetime import datetime, timezone
from io import BytesIO
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from openpyxl import load_workbook
from rest_framework.test import APIClient

from apps.formats.models import DocumentFormat, FormatCategory
from .models import GeneratedDocument


@override_settings(TIME_ZONE='Europe/Istanbul')
class DocumentExportTests(TestCase):
    url = '/api/v1/documents/export/'

    @classmethod
    def setUpTestData(cls):
        cls.admin = get_user_model().objects.create_user('admin', is_staff=True)
        cls.viewer = get_user_model().objects.create_user('viewer')
        cls.category = FormatCategory.objects.create(name='Satış', code='SA')
        cls.first = DocumentFormat.objects.create(code='ORDER', name='Sipariş', category=cls.category)
        second = DocumentFormat.objects.create(code='OFFER', name='Teklif', category=cls.category)
        third = DocumentFormat.objects.create(code='OTHER', name='Diğer')
        for index, (fmt, number) in enumerate([
            (cls.first, '000123'), (cls.first, '=2+2'), (second, 'TKL-01'), (third, 'ETC-02')
        ]):
            GeneratedDocument.objects.create(
                format=fmt, document_number=number, sequence_value=index + 1,
                generated_by=cls.admin, generated_at=datetime(2026, 3, 1, 21, index, tzinfo=timezone.utc),
                status='active' if index else 'used', external_reference='=1+1',
            )

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.admin)

    def workbook(self, **filters):
        response = self.client.get(self.url, filters)
        self.assertEqual(response.status_code, 200)
        self.assertIn('attachment', response['Content-Disposition'])
        self.assertIn('.xlsx', response['Content-Disposition'])
        self.assertIn('no-store', response['Cache-Control'])
        self.addCleanup(response.close)
        return load_workbook(BytesIO(b''.join(response.streaming_content)))

    def test_filtered_export_is_unpaginated_and_uses_safe_excel_types(self):
        sheet = self.workbook(format_id=self.first.id, page=2, page_size=1).active
        self.assertEqual(sheet.freeze_panes, 'B5')
        self.assertEqual(sheet.auto_filter.ref, 'A4:K6')
        self.assertEqual(sheet.max_column, 11)
        self.assertIn('A1:K1', sheet.merged_cells)
        self.assertIn('ORDER', sheet['A3'].value)
        self.assertEqual(sheet['A5'].value, '=2+2')
        self.assertEqual(sheet['A5'].data_type, 's')
        self.assertEqual(sheet['K5'].data_type, 's')
        self.assertEqual(sheet['K5'].value, '=1+1')
        self.assertEqual(sheet['A6'].value, '000123')
        self.assertEqual(sheet['E6'].value, 'Kullanıldı')
        self.assertNotEqual(sheet['E5'].fill.fgColor.rgb, sheet['E6'].fill.fgColor.rgb)
        self.assertEqual(sheet['H6'].value, datetime(2026, 3, 2))

    @override_settings(TIME_ZONE='UTC')
    def test_istanbul_report_does_not_depend_on_server_timezone(self):
        instant = datetime(2026, 3, 1, 21, 0, tzinfo=timezone.utc)
        with patch('apps.documents.export.timezone.now', return_value=instant):
            sheet = self.workbook(search='000123').active
        self.assertEqual(sheet['A2'].value, '02.03.2026 00:00')
        self.assertEqual(sheet['H5'].value, datetime(2026, 3, 2))

    def test_all_category_and_combined_filters(self):
        with self.assertNumQueries(1):
            self.assertEqual(self.workbook().active.max_row, 8)
        self.assertEqual(self.workbook(category=self.category.pk).active.max_row, 7)
        sheet = self.workbook(category=self.category.pk, search='TKL', status='active').active
        self.assertEqual(sheet.max_row, 5)
        self.assertEqual(sheet['A5'].value, 'TKL-01')
        self.assertEqual(self.workbook(search='MISSING').active.max_row, 4)
        self.assertEqual(self.client.get(self.url, {'format_id': 'invalid'}).status_code, 400)

    def test_large_sequence_and_hidden_control_characters_remain_readable(self):
        GeneratedDocument.objects.filter(document_number='000123').update(
            sequence_value=10**16 + 1, external_reference='X\x08Y', generated_by=None,
        )
        sheet = self.workbook(search='000123').active
        self.assertEqual(sheet['F5'].value, '10000000000000001')
        self.assertIsNone(sheet['G5'].value)
        self.assertEqual(sheet['K5'].value, 'XY')

    def test_cancellation_date_is_exported_without_the_reason(self):
        GeneratedDocument.objects.get(document_number='TKL-01').cancel(reason='Eski gerekçe')
        sheet = self.workbook(status='cancelled').active
        self.assertEqual([cell.value for cell in sheet[4][9:]], ['İptal', 'Dış referans'])
        self.assertIsInstance(sheet['J5'].value, datetime)
        self.assertNotIn('Eski gerekçe', [cell.value for cell in sheet[5]])

    def test_sheet_rollover_preserves_all_numbers(self):
        with patch('apps.documents.export.MAX_DATA_ROWS', 2):
            sheets = self.workbook().worksheets
        self.assertEqual(len(sheets), 2)
        self.assertEqual([row[0] for sheet in sheets for row in sheet.iter_rows(min_row=5, values_only=True)],
                         ['ETC-02', 'TKL-01', '=2+2', '000123'])

    def test_viewer_cannot_download(self):
        self.client.force_authenticate(self.viewer)
        self.assertEqual(self.client.get(self.url).status_code, 403)
