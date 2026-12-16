"""Storage for private document attachments. Only the application may write the root."""
import hashlib
from pathlib import Path, PurePosixPath
import re
import warnings
from zipfile import BadZipFile, ZipFile

from django.conf import settings
from django.db import transaction
from PIL import Image
from rest_framework.exceptions import NotFound, ValidationError

from apps.core.exceptions import StorageUnavailable
from .models import DocumentAttachment


MAX_UPLOAD_BYTES = 25 * 1024 * 1024
OFFICE_PARTS = {
    '.docx': 'word/document.xml',
    '.xlsx': 'xl/workbook.xml',
    '.pptx': 'ppt/presentation.xml',
}
IMAGE_FORMATS = {'.jpg': 'JPEG', '.jpeg': 'JPEG', '.png': 'PNG'}


def _matches_format(file, extension):
    if extension == '.pdf':
        if file.read(5) != b'%PDF-':
            return False
        file.seek(max(file.size - 1024, 0))
        return b'%%EOF' in file.read()
    if extension in IMAGE_FORMATS:
        with warnings.catch_warnings():
            warnings.simplefilter('error', Image.DecompressionBombWarning)
            with Image.open(file, formats=[IMAGE_FORMATS[extension]]) as image:
                image.verify()
        return True
    if extension in OFFICE_PARTS and file.read(4) == b'PK\x03\x04':
        # Check container structure only. Never extract user archives on the server.
        with ZipFile(file) as archive:
            names = archive.namelist()
            return ('[Content_Types].xml' in names and OFFICE_PARTS[extension] in names
                    and not any(name.lower().endswith('vbaproject.bin') for name in names))
    return False


def validate_upload(file):
    if not 0 < file.size <= MAX_UPLOAD_BYTES:
        raise ValidationError('Dosya boş veya 25 MB sınırını aşıyor.')
    if re.search(r'[/\\:\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]', file.name):
        raise ValidationError('Geçersiz dosya adı.')
    extension = Path(file.name).suffix.lower()
    try:
        valid = _matches_format(file, extension)
    except (OSError, ValueError, BadZipFile, SyntaxError, Image.DecompressionBombError,
            Image.DecompressionBombWarning):
        valid = False
    finally:
        file.seek(0)
    if not valid:
        raise ValidationError('PDF, DOCX, XLSX, PPTX, JPG veya PNG biçiminde geçerli bir dosya seçin.')


def _component(value):
    """Keep readable directory names and disambiguate altered names on Windows."""
    clean = re.sub(r'[^\w. -]', '_', value).strip(' .')[:42].rstrip(' .')
    if not clean or re.fullmatch(r'(CON|PRN|AUX|NUL|COM\d|LPT\d)(\..*)?', clean, re.IGNORECASE):
        clean = '_' + clean
    if clean != value:
        clean += '-' + hashlib.sha256(value.encode()).hexdigest()[:10]
    return clean


def _directory(document):
    # Reuse the existing directory after a category or format rename.
    previous = document.attachments.values_list('relative_path', flat=True).first()
    if previous:
        return PurePosixPath(previous).parent
    category = document.format.category
    return PurePosixPath(
        _component(category.name if category else 'Kategorisiz'),
        _component(document.format.name),
        _component(document.document_number),
    )


def _private_path(relative):
    root = Path(settings.DOCUMENT_STORAGE_ROOT)
    parts = PurePosixPath(relative).parts
    if not root.is_absolute() or root.is_symlink() or len(parts) != 4:
        raise StorageUnavailable()
    root = root.resolve()
    for public in (settings.STATIC_ROOT, settings.MEDIA_ROOT, settings.BASE_DIR.parent / 'frontend'):
        if root.is_relative_to(Path(public).resolve()):
            raise StorageUnavailable()
    path = root
    for part in parts:
        if part in ('.', '..') or re.search(r'[/\\:]', part):
            raise StorageUnavailable()
        path = path / part
        if path.is_symlink() or path.resolve() != path:
            raise StorageUnavailable()
    return path


def store_attachment(document, user, file):
    """Never overwrite files. Clean up only the new, uncommitted upload on failure."""
    validate_upload(file)
    record = DocumentAttachment(document=document, uploaded_by=user, size=file.size, original_name=file.name)
    name = Path(file.name)
    disk_name = f'{_component(name.stem)}-{record.pk.hex}{name.suffix.lower()}'
    try:
        record.relative_path = (_directory(document) / disk_name).as_posix()
        path = _private_path(record.relative_path)
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        _write_attachment(record, path, file)
    except (OSError, RuntimeError) as exc:
        raise StorageUnavailable() from exc
    return record


def _write_attachment(record, path, file):
    created = False
    try:
        with transaction.atomic():
            with path.open('xb') as output:
                created = True
                for chunk in file.chunks():
                    output.write(chunk)
            record.save(force_insert=True)
    except Exception:
        if created:
            path.unlink(missing_ok=True)
        raise


def open_attachment(record):
    try:
        return _private_path(record.relative_path).open('rb')
    except FileNotFoundError as exc:
        raise NotFound('Dosya bulunamadı.') from exc
    except (OSError, RuntimeError) as exc:
        raise StorageUnavailable() from exc
