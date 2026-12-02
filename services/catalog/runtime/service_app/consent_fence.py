"""Consent withdrawal: Catalog fences production, then tells Eligibility with its own authenticated event.

packages/contracts-eligibility/consent/README.md: on `eligibility.consent-withdrawal-requested.v1` each consumer
fences production and emits `catalog.consent-fenced.v1` with consent_id and revision; Eligibility completes the
withdrawal once both Catalog and Orders have acknowledged.
"""
from typing import Literal
from uuid import UUID, uuid5, NAMESPACE_URL
from pydantic import StrictInt, ValidationError
from bt_contracts_core.errors import PublicError
from bt_contracts_core.models import Contract, EventEnvelope
from bt_events import enqueue

WITHDRAWAL_TYPE = "eligibility.consent-withdrawal-requested.v1"
FENCED_TYPE = "catalog.consent-fenced.v1"


class Withdrawal(Contract):
    consent_id: UUID
    buyer_id: UUID
    brand_id: UUID
    request_id: UUID
    request_revision: StrictInt
    revision: StrictInt
    status: Literal["withdrawal_pending"]


async def fence(tx, event):
    try:
        withdrawal = Withdrawal.model_validate(event.data)
    except ValidationError:
        raise PublicError("invalid_event", "Invalid consent withdrawal.", status=422) from None
    if event.subject != str(withdrawal.consent_id) or withdrawal.revision < 1 or withdrawal.request_revision < 1:
        raise PublicError("invalid_event", "Invalid consent withdrawal.", status=422)
    # The consent names the draft the request was built from. The request row lock orders this fence against
    # a decision confirming at the same moment: whichever takes the lock first, a withdrawn request is never approved.
    row = await tx.fetchrow(
        "SELECT id,buyer_id,brand_id,revision FROM catalog_customization_requests WHERE draft_id=$1 FOR UPDATE",
        withdrawal.request_id,
    )
    if row is not None and (row["buyer_id"] != withdrawal.buyer_id or row["brand_id"] != withdrawal.brand_id):
        raise PublicError("invalid_event_binding", "Consent withdrawal differs from the request.", status=422)
    await tx.execute(
        """INSERT INTO catalog_consent_fences(consent_id,revision,draft_id,buyer_id,brand_id,fenced_request_revision)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING""",
        withdrawal.consent_id, withdrawal.revision, withdrawal.request_id, withdrawal.buyer_id, withdrawal.brand_id,
        row["revision"] if row else 0,
    )
    # One acknowledgement per consent revision, however many times the request is sent.
    await enqueue(
        tx,
        EventEnvelope(
            id=uuid5(NAMESPACE_URL, f"catalog.consent-fenced:{withdrawal.consent_id}:{withdrawal.revision}"),
            type=FENCED_TYPE, source="catalog", subject=str(withdrawal.consent_id), request_id=event.request_id,
            data={"consent_id": str(withdrawal.consent_id), "revision": withdrawal.revision},
        ),
        ["eligibility"],
    )


async def withdrawn(tx, request):
    """True while a consent withdrawal fences this request row (as read by `current`)."""
    return bool(await tx.fetchval(
        "SELECT 1 FROM catalog_consent_fences WHERE draft_id=$1 AND fenced_request_revision>=$2 LIMIT 1",
        request["draft_id"], request["revision"],
    ))
