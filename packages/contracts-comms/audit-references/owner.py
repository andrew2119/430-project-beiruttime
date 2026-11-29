"""Shared reader check and page building for audit reference owners."""
import json
from datetime import datetime, timezone

from bt_contracts.comms.audit_references.models import AuditQuery, OwnerPage

PERMISSION = 'audit.references.read'
NUMBERS = ('limit', 'offset', 'expected_revision')


def may_read(principal, organization_id) -> bool:
    """An operator reads one business with the platform grant or a grant held for that business."""
    if 'operator' not in principal.roles:
        return False
    if PERMISSION in principal.permissions:
        return True
    selected = principal.actor.organization_id
    return ((selected is None or selected == organization_id)
            and organization_id in principal.organizations
            and any(grant.organization_id == organization_id and PERMISSION in grant.permissions
                    for grant in principal.organization_grants))


def query_from(params) -> AuditQuery:
    """Reads the audit question from query parameters; any other shape raises ValueError."""
    values = dict(params)
    if len(params) > 13 or any(len(value) > 512 for value in values.values()) or any(len(params.getlist(key)) != 1 for key in params):
        raise ValueError('Unexpected parameters')
    for key in NUMBERS:
        if key in values:
            if not values[key].isascii() or not values[key].isdigit() or len(values[key]) > 16:
                raise ValueError('Whole numbers only')
            values[key] = int(values[key])
    return AuditQuery.model_validate_json(json.dumps(values))


def instant(value: datetime) -> str:
    return value.astimezone(timezone.utc).isoformat().replace('+00:00', 'Z')


def reference(row) -> dict:
    """One owner row as the contract text of an AuditReference."""
    def text(key):
        return None if row[key] is None else str(row[key])
    return {
        'operation_id': text('operation_id'), 'subject_id': text('subject_id'), 'watch_id': text('watch_id'),
        'actor_id': text('actor_id'), 'organization_id': text('organization_id'),
        'expected_revision': int(row['expected_revision']), 'state': row['state'], 'revision': int(row['revision']),
        'occurred_at': instant(row['occurred_at']), 'reason_code': row['reason_code'],
        'reason_reference': text('reason_reference'), 'pending_reason': row['pending_reason'],
        'next_actor': text('next_actor'),
        'next_review_at': None if row['next_review_at'] is None else instant(row['next_review_at']),
    }


def owner_page(query: AuditQuery, reader_id, revision: int, total: int, items: list[dict]) -> OwnerPage:
    """The validated page; a page the contract refuses raises ValueError."""
    following = query.offset + len(items)
    return OwnerPage.model_validate_json(json.dumps({
        'schema_version': 'audit-references.v1', 'operation_id': str(query.operation_id),
        'organization_id': str(query.organization_id), 'reader_id': str(reader_id),
        'query': query.model_dump(mode='json', exclude_none=True), 'revision': revision, 'items': items,
        'total': total, 'next_offset': following if following < total and following <= 10000 else None,
    }))
