from datetime import datetime, timezone
from io import BytesIO
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from openpyxl import load_workbook
from rest_framework.test import APIClient

from apps.core.models import AccessRole, Role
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
        book = load_workbook(BytesIO(b''.join(response.streaming_content)))
        # The test client closes streamed responses with DB cleanup disconnected.
        # Closing twice sends request_finished inside the test transaction.
        self.assertTrue(response.closed)
        return book

    def test_filtered_export_is_unpaginated_and_uses_safe_excel_types(self):
        sheet = self.workbook(format_id=self.first.id, page=2, page_size=1).active
        self.assertEqual(sheet.freeze_panes, 'B5')
        self.assertEqual(sheet.auto_filter.ref, 'A4:P6')
        self.assertEqual(sheet.max_column, 16)
        self.assertIn('A1:P1', sheet.merged_cells)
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

    def test_select_filters_match_literal_keys_and_codes_before_paging_and_export(self):
        self.first.segments_config = [
            {'type': 'select', 'config': {'key': 'unit__code', 'options': [{'label': 'Satış', 'code': 'A'}]}},
            {'type': 'select', 'config': {'key': 'contains', 'options': [{'label': 'Kat', 'code': '1'}]}},
            {'type': 'context', 'config': {'key': 'note'}},
        ]
        self.first.save()
        matched = {'unit__code': 'A', 'contains': '1'}
        GeneratedDocument.objects.filter(format=self.first).update(context_data=matched)
        for index, data in enumerate([
            {'unit': {'code': 'A'}, 'contains': '1'}, {**matched, 'contains': 1},
            {**matched, 'unit__code': 'AA'}, {**matched, 'unit__code': 'a'}, {'unit__code': 'A'},
        ]):
            GeneratedDocument.objects.create(
                format=self.first, document_number=f'A-1-{index}', sequence_value=index + 5,
                context_data=data, generated_at=datetime.now(timezone.utc),
            )
        filters = {'format_id': self.first.id, 'segment_filters': '{"unit__code":"A","contains":"1"}',
                   'page_size': 1, 'page': 2}
        response = self.client.get('/api/v1/documents/', filters)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['pagination']['count'], 2)
        self.assertEqual([row['document_number'] for row in response.data['data']], ['000123'])
        sheet = self.workbook(**filters).active
        self.assertEqual(sheet.max_row, 6)
        self.assertIn('unit__code = A', sheet['A3'].value)
        self.assertIn('contains = 1', sheet['A3'].value)
        self.assertEqual(self.workbook(**filters, status='used').active.max_row, 5)
        for invalid in ['{', '[]', '{"note":"A"}', '{"unit":"A"}', '{"contains":1}', '{"contains":"2"}']:
            with self.subTest(invalid=invalid):
                query = {'format_id': self.first.id, 'segment_filters': invalid}
                self.assertEqual(self.client.get('/api/v1/documents/', query).status_code, 400)
                self.assertEqual(self.client.get(self.url, query).status_code, 400)
        self.assertEqual(self.client.get(self.url, {'segment_filters': filters['segment_filters']}).status_code, 400)

    def test_select_filters_require_format_access_before_option_validation(self):
        AccessRole.objects.filter(pk=Role.VIEWER).update(permissions=['documents.view', 'documents.export'])
        self.client.force_authenticate(self.viewer)
        query = {'format_id': self.first.id, 'segment_filters': '{"unit":"A"}'}
        self.assertEqual(self.client.get('/api/v1/documents/', query).status_code, 403)
        self.assertEqual(self.client.get(self.url, query).status_code, 403)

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
        self.assertEqual([cell.value for cell in sheet[4][9:]], [
            'İptal', 'Dış referans', 'Kaynak', 'Aktaran', 'Aktarım tarihi', 'Belge adı', 'Revizyon',
        ])
        self.assertEqual([cell.value for cell in sheet[5][11:]], ['Üretim', None, None, None, 1])
        self.assertIsInstance(sheet['J5'].value, datetime)
        self.assertNotIn('Eski gerekçe', [cell.value for cell in sheet[5]])

    def test_name_search_and_literal_text_for_all_revisions(self):
        doc = GeneratedDocument.objects.get(document_number='000123')
        doc.document_name = '=SUM(1)'
        doc.save(update_fields=['document_name'])
        doc.create_revision(self.admin)
        sheet = self.workbook(search='sum').active
        self.assertEqual([cell.value for cell in sheet['P'][4:]], [2, 1])
        self.assertEqual(sheet['O5'].value, '=SUM(1)')
        self.assertEqual(sheet['O5'].data_type, 's')

    def test_sheet_rollover_preserves_all_numbers(self):
        with patch('apps.documents.export.MAX_DATA_ROWS', 2):
            sheets = self.workbook().worksheets
        self.assertEqual(len(sheets), 2)
        self.assertEqual([row[0] for sheet in sheets for row in sheet.iter_rows(min_row=5, values_only=True)],
                         ['ETC-02', 'TKL-01', '=2+2', '000123'])

    def test_viewer_cannot_download(self):
        self.client.force_authenticate(self.viewer)
        self.assertEqual(self.client.get(self.url).status_code, 403)
