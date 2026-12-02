"""Eligibility asks Orders to fence a withdrawn consent; Orders holds that request's jobs, then says so."""
import hashlib
import json
from uuid import NAMESPACE_URL, UUID, uuid5

from bt_contracts_core.models import EventEnvelope
from bt_runtime.event_http import build_event_router
from fastapi import HTTPException

from bt_events import enqueue

WITHDRAWN = "eligibility.consent-withdrawal-requested.v1"
FENCED = "orders.consent-fenced.v1"
ENDED = ("expired_released",)


async def fence(tx, event):
    """Record the withdrawal, hold every unfinished customization job under it, then queue the acknowledgement.

    The record, the holds and the acknowledgement commit together, so Eligibility is never told before the fence holds.
    Nothing is cancelled, refunded or deleted, and repair jobs are never selected."""
    try:
        data = event.data
        consent, buyer, brand, request = (UUID(data[name]) for name in ("consent_id", "buyer_id", "brand_id", "request_id"))
        revision, request_revision = int(data["revision"]), int(data["request_revision"])
        if str(consent) != event.subject or revision < 1 or request_revision < 1:
            raise ValueError("shape")
    except (KeyError, TypeError, ValueError):
        raise HTTPException(422) from None
    first = await tx.fetchval(
        """INSERT INTO l20_consent_withdrawals(consent_id,revision,buyer_id,brand_id,request_id,request_revision,
        status,held_jobs,event_id) VALUES($1,$2,$3,$4,$5,$6,'fenced',0,$7) ON CONFLICT DO NOTHING RETURNING 1""",
        consent, revision, buyer, brand, request, request_revision, event.id,
    )
    held = 0
    jobs = await tx.fetch(
        """SELECT o.id,o.organization_id FROM l08_orders o JOIN l13_job_bindings b ON b.order_id=o.id
        WHERE o.order_kind='customization_job' AND o.buyer_id=$1 AND b.binding->>'request_id'=$2
        AND (b.binding->>'request_revision')::int=$3 AND o.state <> ALL($4::text[])
        ORDER BY o.id FOR UPDATE OF o""",
        buyer, str(request), request_revision, list(ENDED),
    )
    for job in jobs:
        operation = uuid5(NAMESPACE_URL, f"consent-withdrawn:{consent}:{revision}:{job['id']}")
        digest = hashlib.sha256(str(operation).encode()).hexdigest()
        latest = await tx.fetchval("SELECT max(hold_revision) FROM l19_order_work_holds WHERE order_id=$1", job["id"])
        added = await tx.fetchval(
            """INSERT INTO l19_order_work_holds(operation_id,order_id,organization_id,actor_id,kind,digest,hold_revision,
            receipt) VALUES($1,$2,$3,$4,'consent_withdrawn',$5,$6,$7::jsonb) ON CONFLICT DO NOTHING RETURNING 1""",
            operation, job["id"], job["organization_id"], buyer, digest, (latest or 0) + 1,
            json.dumps({"state": "held", "kind": "consent_withdrawn", "work_held": True}),
        )
        held += bool(added)
    if first:
        await tx.execute(
            "UPDATE l20_consent_withdrawals SET held_jobs=$3 WHERE consent_id=$1 AND revision=$2", consent, revision, held
        )
    await enqueue(tx, EventEnvelope(
        type=FENCED, source="orders", subject=str(consent), request_id=event.request_id,
        data={"consent_id": str(consent), "revision": revision},
    ), ["eligibility"])


events = build_event_router("orders.consent.v1", {WITHDRAWN: ("eligibility", fence)})
