"""Fence fresh marketplace admission through the native Orders transaction cutoff."""

import hashlib
import json
from datetime import timedelta

from bt_bulkheads import Unavailable
from bt_contracts_core.errors import AccessDenied, PublicError
from bt_contracts_core.models import Contract
from pydantic import AwareDatetime, Field, ValidationError
from typing import Literal

from .authority_transport import transaction_deadline
from .orders_dependencies import clients, delivery_headers, require_marketplace_activity


class Reply(Contract):
    binding_hash: str = Field(pattern=r'^[a-f0-9]{64}$')
    held_until: AwareDatetime
    status: Literal['held', 'suspended']


async def require_admission(tx, request, actor):
    require_marketplace_activity(actor)
    try:
        if not actor.actor.session_id:
            raise ConnectionError('current_session_required')
        cutoff = await transaction_deadline(tx)
        held_until = cutoff + timedelta(seconds=1)
        body = json.dumps({'actor_id': str(actor.actor.subject_id), 'session_id': str(actor.actor.session_id),
                           'hold_until': held_until.isoformat()}, sort_keys=True, separators=(',', ':')).encode()
        response = await clients(request.app)['identity'].request('POST', '/internal/v1/marketplace-admission',
            content=body, headers=delivery_headers('identity') | {'Content-Type': 'application/json'})
        if isinstance(response, Unavailable) or response.status_code != 200:
            raise ConnectionError('marketplace_admission_unavailable')
        reply = Reply.model_validate_json(response.content)
        if reply.binding_hash != hashlib.sha256(body).hexdigest() or reply.held_until < held_until:
            raise ConnectionError('marketplace_admission_unconfirmed')
        if await tx.fetchval('SELECT clock_timestamp()') >= cutoff:
            raise ConnectionError('marketplace_admission_expired')
        if reply.status == 'suspended':
            raise AccessDenied('New marketplace activity is suspended.')
    except (ConnectionError, RuntimeError, TimeoutError, ValidationError, ValueError, AttributeError):
        raise PublicError('marketplace_admission_unavailable', 'New activity cannot be confirmed. Retry the same operation.',
                          status=503) from None
