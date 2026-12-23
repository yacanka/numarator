"""Create a filtered, pageless workbook using the document list's access and filter pipeline."""
import json
import re
from datetime import datetime
from itertools import chain
from tempfile import SpooledTemporaryFile
from zoneinfo import ZoneInfo

from django.http import FileResponse
from django.utils import timezone
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import extend_schema
from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.styles import Alignment, Font, NamedStyle, PatternFill
from openpyxl.utils import get_column_letter
from rest_framework.decorators import action

from .models import DocumentStatus

XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
REPORT_ZONE = ZoneInfo('Europe/Istanbul')
HEADER_ROW = 4
MAX_DATA_ROWS = 1_048_576 - HEADER_ROW
COLUMNS = (
    ('Belge numarası', 32), ('Kategori', 22), ('Format kodu', 18), ('Format adı', 27),
    ('Durum', 19), ('Sıra', 14), ('Oluşturan', 22), ('Oluşturulma', 23),
    ('Kullanım', 23), ('İptal', 23), ('Dış referans', 27),
    ('Kaynak', 20), ('Aktaran', 22), ('Aktarım tarihi', 23),
    ('Belge adı', 32), ('Revizyon', 12),
)
LAST_COLUMN = get_column_letter(len(COLUMNS))
INVALID_XML = re.compile(r'[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]')


def _add_styles(book):
    def add(name, background, color, *, size=11, bold=False, center=False):
        book.add_named_style(NamedStyle(
            name=name, fill=PatternFill('solid', fgColor=background),
            font=Font(name='Calibri', size=size, color=color, bold=bold),
            alignment=Alignment(horizontal='center' if center else 'left', vertical='center',
                                indent=0 if center else 1),
        ))

    add('title', '142F4C', 'FFFFFF', size=17, bold=True)
    add('subtitle', '142F4C', 'BCE1EE')
    add('filters', 'E6F2F6', '1C4757')
    add('heading', '106B76', 'FFFFFF', bold=True)
    add('even', 'F1F6FA', '18344E')
    add('odd', 'FFFFFF', '18344E')


def _add_status_style(book, status):
    """Use the configured fill and choose the more legible of black and white."""
    fill = status.color[1:]
    channels = [int(fill[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    linear = [x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in channels]
    luminance = sum(value * weight for value, weight in zip(linear, (0.2126, 0.7152, 0.0722)))
    book.add_named_style(NamedStyle(
        name=status.code, fill=PatternFill('solid', fgColor=fill),
        font=Font(name='Calibri', size=11, bold=True, color='000000' if luminance > 0.179 else 'FFFFFF'),
        alignment=Alignment(horizontal='center', vertical='center'),
    ))


def _cell(sheet, value, style):
    if isinstance(value, str):
        # Explicit text also preserves leading zeroes and literal Excel errors/formulas.
        cell = WriteOnlyCell(sheet, value=INVALID_XML.sub('', value))
        cell.data_type = 's'
    else:
        cell = WriteOnlyCell(sheet, value=value)
    cell.style = style
    if cell.data_type == 'd':
        cell.number_format = 'dd.mm.yyyy hh:mm:ss' if isinstance(value, datetime) else 'dd.mm.yyyy'
    return cell


def _filter_summary(params, first):
    format_label = params.get('format_id')
    category_label = params.get('category')
    status_label = params.get('status')
    if status_label and first:
        status_label = first.get_status_display()
    elif status_label:
        status_label = DocumentStatus.objects.filter(pk=status_label).values_list('name', flat=True).first() or status_label
    if first and format_label:
        format_label = first.format.code
    if first and category_label and first.format.category:
        category_label = first.format.category.name
    values = {
        'Format': format_label, 'Kategori': category_label,
        'Durum': status_label,
        'Arama': params.get('search'), 'Başlangıç': params.get('date_from'), 'Bitiş': params.get('date_to'),
        'Kullanıcı No': params.get('generated_by'),
    }
    # Already validated by GeneratedDocumentFilter. Keep keys distinct from the standard filter names.
    segments = json.loads(params.get('segment_filters', '').strip() or '{}')
    items = chain(values.items(), segments.items())
    return '   •   '.join(f'{key} = {value}' for key, value in items if value) or 'Tüm belgeler'


def _start_sheet(book, summary, timestamp):
    sheet = book.create_sheet('Belgeler' if not book.worksheets else f'Belgeler {len(book.worksheets) + 1}')
    sheet.freeze_panes = 'B5'
    sheet.sheet_view.showGridLines = False
    sheet.sheet_format.defaultRowHeight = 21
    sheet.print_title_rows = '1:4'
    sheet.page_setup.orientation = 'landscape'
    sheet.page_setup.fitToWidth = 1
    sheet.page_setup.fitToHeight = 0
    sheet.sheet_properties.pageSetUpPr.fitToPage = True
    for index, (_, width) in enumerate(COLUMNS, start=1):
        sheet.column_dimensions[get_column_letter(index)].width = width
    for row, (text, style, height) in enumerate([
        ('Numaratör   /   Belge raporu', 'title', 34),
        (timestamp.strftime('%d.%m.%Y %H:%M'), 'subtitle', 23),
        (summary, 'filters', 26),
    ], start=1):
        sheet.merged_cells.add(f'A{row}:{LAST_COLUMN}{row}')
        sheet.row_dimensions[row].height = height
        sheet.append([_cell(sheet, text, style)])
    sheet.row_dimensions[HEADER_ROW].height = 25
    sheet.append([_cell(sheet, label, 'heading') for label, _ in COLUMNS])
    return sheet


def _local_time(timestamp):
    return timezone.localtime(timestamp, REPORT_ZONE).replace(tzinfo=None) if timestamp else None


def _document_row(sheet, record, style):
    fmt = record.format
    # Excel can only represent 15 significant digits in a numeric cell.
    sequence = record.sequence_value
    if sequence is not None and sequence >= 10**15:
        sequence = str(sequence)
    batch = record.historical_import
    created = _local_time(record.generated_at)
    values = (
        record.document_number, fmt.category.name if fmt.category else None, fmt.code, fmt.name,
        record.get_status_display(), sequence, record.generated_by.username if record.generated_by else None,
        created.date() if batch else created, _local_time(record.used_at), _local_time(record.cancelled_at),
        record.external_reference, 'Geçmiş belge' if batch else 'Üretim',
        batch.imported_by_username if batch else None, _local_time(batch.imported_at) if batch else None,
        record.document_name, record.revision_number,
    )
    return [_cell(sheet, value, record.status if index == 4 else style) for index, value in enumerate(values)]


def _write_report(output, queryset, params, timestamp):
    book = Workbook(write_only=True)
    _add_styles(book)
    rows = queryset.iterator(chunk_size=500)
    first = next(rows, None)
    summary = _filter_summary(params, first)
    sheet = _start_sheet(book, summary, timestamp)
    count = 0
    styled = set()
    for record in chain([first] if first else [], rows):
        if record.status not in styled:
            _add_status_style(book, record.status_definition)
            styled.add(record.status)
        if count == MAX_DATA_ROWS:
            sheet.auto_filter.ref = f'A{HEADER_ROW}:{LAST_COLUMN}{HEADER_ROW + count}'
            sheet = _start_sheet(book, summary, timestamp)
            count = 0
        sheet.append(_document_row(sheet, record, 'even' if count % 2 else 'odd'))
        count += 1
    sheet.auto_filter.ref = f'A{HEADER_ROW}:{LAST_COLUMN}{HEADER_ROW + count}'
    book.save(output)


class DocumentExportMixin:
    @extend_schema(filters=True, responses={(200, XLSX): OpenApiTypes.BINARY})
    @action(detail=False, methods=['get'], pagination_class=None)
    def export(self, request):
        """Download all matching documents as an Excel report."""
        queryset = self.filter_queryset(self.get_queryset()).select_related('format__category', 'status_definition').only(
            'document_number', 'format__category__name', 'format__code', 'format__name',
            'status_definition__name', 'status_definition__color', 'sequence_value', 'generated_by__username', 'generated_at',
            'used_at', 'cancelled_at', 'external_reference', 'document_name', 'revision_number',
            'historical_import__imported_by_username', 'historical_import__imported_at',
        )
        timestamp = timezone.localtime(timezone=REPORT_ZONE)
        output = SpooledTemporaryFile(max_size=4 * 1024 * 1024, mode='w+b')
        try:
            _write_report(output, queryset, request.query_params, timestamp)
            output.seek(0)
            response = FileResponse(output, as_attachment=True, content_type=XLSX,
                                    filename=f'belgeler-{timestamp:%Y%m%d-%H%M%S}.xlsx')
            response['Cache-Control'] = 'private, no-store'
            return response
        except Exception:
            output.close()
            raise
