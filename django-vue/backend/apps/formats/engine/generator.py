import hashlib
import json
import logging
import threading
from contextlib import contextmanager, nullcontext
from datetime import timedelta
from functools import cached_property
from itertools import count, islice
from typing import Any, Dict, List, Optional

from django.core.cache import cache
from django.db import IntegrityError, connection, transaction
from django.db.models import Max
from django.db.models.fields.json import KeyTextTransform
from django.utils import timezone
from redis.exceptions import RedisError

from apps.core.exceptions import DuplicateNumberError, GenerationBusy

from .segments import (
    BaseSegment, ChecksumSegment, ContextSegment, SegmentConfig, SelectSegment, UserCodeSegment,
    SequenceSegment, get_segment_class, grouped_keys,
)

logger = logging.getLogger(__name__)
_local_locks: dict[str, threading.Lock] = {}
_local_locks_guard = threading.Lock()


def group_digest(codes):
    """Match SharePoint canonical JSON for the ASCII selection keys and codes."""
    if not codes:
        return ''
    payload = json.dumps(codes, sort_keys=True, separators=(',', ':'))
    return hashlib.sha256(payload.encode('utf-8')).hexdigest()


class DocumentNumberGenerator:
    """Generate unique document numbers from a persisted format definition."""

    LOCK_PREFIX = 'docnum:lock:'
    LOCK_TIMEOUT = 30
    MAX_DUPLICATE_RETRIES = 5

    def __init__(self, format_instance):
        """Build a generator for one document format instance."""
        self.format = format_instance

    @cached_property
    def segments(self):
        # Lifecycle operations must be able to lock even an invalid historical definition.
        return self._build_segments()

    def generate(
        self,
        context_data: Optional[Dict[str, Any]] = None,
        user=None,
        metadata: Optional[Dict[str, Any]] = None,
        source_credential=None,
        external_reference: str = '',
    ) -> 'GeneratedDocument':
        """Generate and persist one unique document number."""
        with self.generation_lock():
            return self.generate_locked(
                context_data,
                user,
                metadata,
                source_credential,
                external_reference,
            )

    @transaction.atomic
    def generate_locked(
        self,
        context_data: Optional[Dict[str, Any]] = None,
        user=None,
        metadata: Optional[Dict[str, Any]] = None,
        source_credential=None,
        external_reference: str = '',
    ) -> 'GeneratedDocument':
        """Generate inside a caller-held generation_lock and database transaction.

        Coordinators must acquire the format lock before opening their outer
        transaction and keep it until commit, including idempotency writes.
        """
        return self._generate_with_retries(
            context_data, user, metadata, source_credential, external_reference,
        )

    def preview(self, context_data: Optional[Dict[str, Any]] = None, user=None) -> str:
        """Render a non-persistent preview using the sequence start value."""
        context = self._build_context(timezone.now(), self.format.sequence_start, context_data, user)
        return self._render_number(context, preview=True)

    def bulk_generate(
        self,
        count: int,
        context_data: Optional[Dict[str, Any]] = None,
        user=None,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> List['GeneratedDocument']:
        """Generate a batch atomically, rolling back every item on failure."""
        with self.generation_lock(), transaction.atomic():
            return self.bulk_generate_locked(count, context_data, user, metadata)

    def bulk_generate_locked(self, count, context_data=None, user=None, metadata=None):
        """Generate in a caller-held format lock and transaction, like generate_locked."""
        if type(count) is not int or not 1 <= count <= 1000:
            raise ValueError('Bulk generation requires a count between 1 and 1000')
        return [
            self._generate_with_retries(context_data, user, metadata, None, '')
            for _ in range(count)
        ]

    def _build_segments(self) -> List[BaseSegment]:
        segments = []
        for segment_config in sorted(self.format.segments_config, key=self._segment_order):
            segment_type = segment_config.get('type')
            options = segment_config.get('config', {})
            segment = get_segment_class(segment_type)(SegmentConfig(**options))
            segment.label = (segment_config.get('label') or '').strip()
            segments.append(segment)
        return segments

    @staticmethod
    def _segment_order(segment_config: Dict[str, Any]) -> int:
        return int(segment_config.get('order', 0))

    def generation_lock(self):
        """Serialize a format's generation before starting a transaction."""
        return self.document_write_lock(self.format.id)

    @classmethod
    def document_write_lock(cls, format_id=None):
        """SQLite needs one writer even before reading a revision's source document.

        Row-locking databases only need an extra lock for operations that allocate numbers.
        """
        if connection.vendor == 'sqlite':
            format_id = 'sqlite'
        elif format_id is None:
            return nullcontext()
        lock_key = f'{cls.LOCK_PREFIX}{format_id}'
        lock = getattr(cache, 'lock', lambda *args, **kwargs: None)(lock_key, cls.LOCK_TIMEOUT)
        return cls._redis_lock(lock, format_id) if lock else cls._thread_lock(lock_key)

    @staticmethod
    @contextmanager
    def _redis_lock(lock, format_id):
        acquired = lock.acquire(blocking=True, blocking_timeout=10)
        if not acquired:
            raise GenerationBusy()
        try:
            yield
        finally:
            try:
                lock.release()
            except RedisError:
                # Release happens after commit. A lost connection or expired lease
                # must not turn a committed result into an apparent failure.
                logger.warning('Could not release generation lock for format=%s', format_id,
                               exc_info=True)

    @staticmethod
    @contextmanager
    def _thread_lock(lock_key: str):
        with _local_locks_guard:
            lock = _local_locks.setdefault(lock_key, threading.Lock())
        with lock:
            yield

    def _generate_with_retries(
        self,
        context_data,
        user,
        metadata,
        source_credential,
        external_reference,
    ):
        sequential = any(isinstance(segment, SequenceSegment) for segment in self.segments)
        # Only a visible sequence guarantees progress through occupied numbers.
        attempts = count() if sequential else range(self.MAX_DUPLICATE_RETRIES)
        for attempt in attempts:
            try:
                return self._generate_internal(
                    context_data,
                    user,
                    metadata,
                    source_credential,
                    external_reference,
                    scan=sequential and attempt > 0,
                )
            except DuplicateNumberError:
                logger.warning('Duplicate document number retry=%s', attempt + 1)
        raise RuntimeError('Could not generate a unique document number')

    def _generate_internal(
        self,
        context_data,
        user,
        metadata,
        source_credential,
        external_reference,
        *,
        scan,
    ):
        from apps.documents.models import GeneratedDocument

        now = timezone.now()
        codes = {
            segment.config.get('key'): segment.generate({'context_data': context_data or {}})
            for segment in self.segments
            if isinstance(segment, SelectSegment) and segment.config.get('group_sequence') is True
        }
        sequence = self._get_next_sequence(now, group_digest(codes))
        context = self._build_context(now, sequence.current_value, context_data, user)
        document_number = self._next_available(sequence, context) if scan else self._render_number(context)
        self._validate_document_number(document_number)
        try:
            # Roll back only this insert on a collision. Keep the candidate's
            # counter increment so the next attempt can use a different number.
            with transaction.atomic():
                return GeneratedDocument.objects.create(
                    format=self.format,
                    document_number=document_number,
                    sequence_value=sequence.current_value,
                    context_data=context_data or {},
                    generated_by=user,
                    generated_at=now,
                    metadata=metadata or {},
                    source_credential=source_credential,
                    external_reference=external_reference,
                )
        except IntegrityError as error:
            if self._is_number_collision(error, GeneratedDocument):
                raise DuplicateNumberError() from error
            raise

    def _next_available(self, sequence, context):
        """On collision, skip occupied runs in windows while holding the counter lock."""
        from apps.documents.models import GeneratedDocument

        candidates = iter(range(sequence.current_value, 2**63, sequence.step))
        while window := list(islice(candidates, 64)):
            numbers = [
                self._render_number({**context, 'sequence_value': value}) for value in window
            ]
            occupied = set(GeneratedDocument.objects.filter(document_number__in=numbers)
                           .order_by().values_list('document_number', flat=True))
            for value, number in zip(window, numbers):
                if number in occupied:
                    continue
                if value != sequence.current_value:
                    sequence.current_value = value
                    sequence.save(update_fields=['current_value', 'updated_at'])
                return number
        raise ValueError('Sequence cannot advance within the supported integer range')

    @staticmethod
    def _is_number_collision(error, document_model) -> bool:
        """Either the first revision or its newer head can block number allocation."""
        table = document_model._meta.db_table
        cause = error.__cause__
        if connection.vendor == 'sqlite':
            conflict = f'UNIQUE constraint failed: {table}.document_number'
            return str(cause) in (conflict, f'{conflict}, {table}.revision_number')
        constraint_name = getattr(getattr(cause, 'diag', None), 'constraint_name', None)
        if not constraint_name:
            return False
        with connection.cursor() as cursor:
            constraints = connection.introspection.get_constraints(cursor, table)
        constraint = constraints.get(constraint_name, {})
        return constraint.get('unique', False) and constraint.get('columns') in (
            ['document_number'], ['document_number', 'revision_number'],
        )

    def _build_context(self, now, sequence_value, context_data=None, user=None) -> Dict[str, Any]:
        return {
            'timestamp': now,
            'sequence_value': sequence_value,
            'context_data': context_data or {},
            'format': self.format,
            'user': user,
        }

    def _render_number(self, context: Dict[str, Any], *, preview=False) -> str:
        parts = []
        for segment in self.segments:
            if isinstance(segment, ChecksumSegment):
                context['partial_number'] = ''.join(parts)
            if (preview and isinstance(segment, (SelectSegment, ContextSegment))
                    and segment.config.get('key') not in context['context_data']):
                parts.append(segment.preview())
            elif preview and isinstance(segment, UserCodeSegment) and not context['user']:
                parts.append(segment.preview())
            else:
                parts.append(segment.generate(context))
        return ''.join(parts)

    def _validate_document_number(self, document_number: str) -> None:
        from apps.documents.models import GeneratedDocument

        limit = GeneratedDocument._meta.get_field('document_number').max_length
        if not document_number.strip() or len(document_number) > limit:
            raise ValueError(f'Document number must contain text and be at most {limit} characters')
        if not self.format.validation_regex:
            return
        import re

        if not re.fullmatch(self.format.validation_regex, document_number):
            raise ValueError('Generated number does not match validation pattern')

    def resume_current_period(self):
        """After a period change, keep prior issues reserved under the format lock."""
        from apps.documents.statistics import midnight

        now = timezone.now()
        period = self.format.sequence_reset_period
        documents = self.format.generated_documents.filter(historical_import__isnull=True, revision_number=1)
        if period != 'never':
            today = timezone.localdate(now)
            start = {
                'daily': today,
                'weekly': today - timedelta(days=today.weekday()),
                'monthly': today.replace(day=1),
                'quarterly': today.replace(month=((today.month - 1) // 3) * 3 + 1, day=1),
                'yearly': today.replace(month=1, day=1),
            }[period]
            documents = documents.filter(generated_at__gte=midnight(start), generated_at__lte=now)
        key = self._get_period_key(now, period)
        fields = sorted(grouped_keys(self.format.segments_config))
        if fields:
            self._resume_groups(documents, fields, key, now)
            return
        last = documents.aggregate(last=Max('sequence_value'))['last']
        if last is None:
            return
        target = self.format.sequences.filter(period_key=key, group_key='')
        # Never lower a counter or consume a higher configured start prematurely.
        advanced = target.filter(current_value__lt=last).update(current_value=last, updated_at=now)
        if not advanced and last >= self.format.sequence_start:
            self.format.sequences.get_or_create(
                period_key=key, group_key='', defaults={'current_value': last, 'step': self.format.sequence_step},
            )

    def _resume_groups(self, documents, fields, period_key, now):
        """Group in SQL, including codes since removed from the selection list."""
        from apps.formats.models import FormatSequence

        columns = [KeyTextTransform(field, 'context_data') for field in fields]
        maxima = documents.order_by().values_list(*columns).annotate(last=Max('sequence_value')).iterator()
        counters = self.format.sequences.filter(period_key=period_key)
        while batch := list(islice(maxima, 400)):
            values = {group_digest(dict(zip(fields, row[:-1]))): row[-1] for row in batch}
            existing = {counter.group_key: counter for counter in counters.filter(group_key__in=values)}
            updates, additions = [], []
            for group_key, last in values.items():
                counter = existing.get(group_key)
                if counter and last > counter.current_value:
                    counter.current_value = last
                    counter.updated_at = now
                    updates.append(counter)
                elif not counter:
                    # A group with issues in this period has already consumed its start.
                    additions.append(FormatSequence(
                        format=self.format, period_key=period_key, group_key=group_key,
                        current_value=last, step=self.format.sequence_step,
                    ))
            FormatSequence.objects.bulk_update(updates, ['current_value', 'updated_at'])
            FormatSequence.objects.bulk_create(additions)

    def _get_next_sequence(self, now, group_key):
        from apps.formats.models import FormatSequence

        period_key = self._get_period_key(now, self.format.sequence_reset_period)
        sequence, created = FormatSequence.objects.select_for_update().get_or_create(
            format=self.format,
            period_key=period_key,
            group_key=group_key,
            defaults=self._sequence_defaults(),
        )
        if created:
            return sequence
        sequence.step = self.format.sequence_step
        if sequence.step < 1 or sequence.current_value > 2**63 - 1 - sequence.step:
            raise ValueError('Sequence cannot advance within the supported integer range')
        sequence.current_value += sequence.step
        sequence.save(update_fields=['current_value', 'step', 'updated_at'])
        return sequence

    def _sequence_defaults(self) -> Dict[str, int]:
        if self.format.sequence_step < 1:
            raise ValueError('Sequence step must be at least 1')
        return {
            'current_value': self.format.sequence_start,
            'step': self.format.sequence_step,
        }

    @staticmethod
    def _get_period_key(now, reset_period: str) -> str:
        local_now = timezone.localtime(now)
        period_map = {
            'never': 'ALL',
            'daily': local_now.strftime('%Y%m%d'),
            'weekly': local_now.strftime('%G-W%V'),
            'monthly': local_now.strftime('%Y%m'),
            'quarterly': f'{local_now.year}-Q{((local_now.month - 1) // 3) + 1}',
            'yearly': local_now.strftime('%Y'),
        }
        return period_map.get(reset_period, 'ALL')
