import hashlib
import json

from django.db import transaction
from django.shortcuts import get_object_or_404
from rest_framework.exceptions import AuthenticationFailed, NotFound, PermissionDenied

from apps.formats.models import DocumentFormat
from apps.formats.serializers import validate_required_format_context

from .exceptions import Conflict
from .models import ApiCredential, IdempotencyRecord


def request_digest(payload):
    """Build a deterministic, non-reversible fingerprint for retry validation."""
    canonical_payload = json.dumps(
        payload,
        ensure_ascii=False,
        sort_keys=True,
        separators=(',', ':'),
    )
    return hashlib.sha256(canonical_payload.encode('utf-8')).hexdigest()


def validate_idempotency_payload(record, payload):
    """Reject reuse of a retry key for a different normalized request body."""
    if record.request_hash != request_digest(payload):
        raise Conflict('This Idempotency-Key was already used with a different request body.')


def generate_idempotently(*, credential, idempotency_key, document_format, payload, user):
    """Commit the retry record and number before releasing the format lock."""
    generator = document_format.get_generator()
    # All generation paths take the format lock before database write locks.
    with generator.generation_lock():
        return _generate_idempotently(
            credential=credential,
            idempotency_key=idempotency_key,
            generator=generator,
            payload=payload,
            user=user,
        )


@transaction.atomic
def _generate_idempotently(*, credential, idempotency_key, generator, payload, user):
    # An administrator can revoke the key while this request waits for the format.
    # Lock only the credential row (owner is nullable on PostgreSQL).
    current_key = ApiCredential.objects.select_for_update(of=('self',)).select_related('owner').filter(
        pk=credential.pk, key_hash=credential.key_hash, owner_id=user.pk,
    ).first()
    if not current_key or not current_key.is_usable:
        raise AuthenticationFailed('Invalid or inactive API key.')
    if 'numbers:generate' not in current_key.scopes:
        raise PermissionDenied('The API key does not have the required scope.')
    allowed = current_key.get_allowed_format_ids()
    if allowed and generator.format.pk not in allowed:
        raise NotFound('Active format not found or not allowed for this API key.')

    payload_hash = request_digest(payload)
    record, created = IdempotencyRecord.objects.select_for_update().get_or_create(
        credential=credential,
        key=idempotency_key,
        defaults={'request_hash': payload_hash},
    )

    validate_idempotency_payload(record, payload)
    if record.document_id:
        return record.document, True

    # A format can change or disappear while waiting for the generation lock.
    current = get_object_or_404(
        DocumentFormat.objects.select_for_update(), pk=generator.format.pk,
        code__iexact=payload['format_code'], status='active',
    )
    validate_required_format_context(current, payload.get('context_data', {}))
    document = current.get_generator().generate_locked(
        context_data=payload.get('context_data'),
        user=user,
        metadata=payload.get('metadata'),
        source_credential=credential,
        external_reference=payload.get('external_reference', ''),
    )
    record.document = document
    record.save(update_fields=['document', 'updated_at'])
    return document, not created
