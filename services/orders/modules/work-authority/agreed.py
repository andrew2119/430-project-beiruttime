"""The job opened by a customer's agreement to a repair price.

The customer asks Orders to open it. Orders reads the accepted price from Pricing as that customer, has Pricing
confirm it still rests on the current request and assessment, checks the business is still offering care, and
allocates the job through its own guarded steps. One agreement opens one job however often it is asked, and a
second price for the same repair opens nothing while the earlier job still holds."""
from datetime import datetime, timedelta, timezone
from uuid import NAMESPACE_URL, UUID, uuid5

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict
from bt_bulkheads import Unavailable
from bt_contracts.orders.allocation.guarded_v3 import CurrentJobDecision, JobBinding
from bt_contracts.orders.journal.v2 import AcceptedMoney
from bt_contracts_core.errors import AccessDenied, PublicError
from service_app.exact_quote import upstream
from service_app.orders_dependencies import clients, principal
from .routes import sibling

router = APIRouter(prefix="/v1/work-authority", tags=["work-authority-v1"])
allocate_job = sibling("L08.allocation", "allocation", "commitment/jobs.py:allocate_job")
SOURCE = uuid5(NAMESPACE_URL, "beirut-time:orders:repair-quote-job")
# Another live job of this request, at any business: still to be paid, or holding payment for any of these
# diagnosed lines. A diagnosis saved again with the same lines keeps their references.
SAME_REPAIR = """SELECT 1 FROM l13_job_bindings b JOIN l08_orders o ON o.id=b.order_id
    JOIN l08_watches w ON w.id=o.watch_id
    WHERE b.binding->>'request_id'=$1 AND o.id<>$2
    AND w.source_id=o.id AND w.status IN ('reserved','fenced')
    AND (o.state<>'paid_held' OR (b.binding->>'assessment_id'=$3 AND b.binding->'accepted_line_ids' ?| $4::text[]))
    LIMIT 1"""


class Agreement(BaseModel):
    model_config = ConfigDict(extra="forbid")
    quote_id: UUID


def unavailable():
    return PublicError("job_source_unavailable", "The agreed price could not be checked. Try again.", status=503)


async def ask(request, service, path):
    response = await clients(request.app)[service].request(
        "GET", path, headers={"Authorization": request.headers.get("Authorization", ""),
                              "X-Request-ID": request.state.request_id})
    if isinstance(response, Unavailable):
        raise unavailable()
    if response.status_code == 401:
        raise HTTPException(401)
    if response.status_code in (403, 404):
        raise HTTPException(404)
    if response.status_code != 200:
        raise unavailable()
    try:
        body = response.json()
        if not isinstance(body, dict):
            raise ValueError()
    except ValueError:
        raise unavailable() from None
    return body


class AcceptedPrice:
    """The price its customer agreed to, with the member who sent it acting for the business."""

    def __init__(self, money, seller_type, listing_id, sample):
        self.money, self.seller_type = money, seller_type
        self.listing_id, self.sample = listing_id, sample

    async def prepare(self, tx, binding):
        # Openings of one request run one at a time, so two prices cannot both pass the check below.
        await tx.execute("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
                         f"l13-care-request:{binding.request_id}")
        if await tx.fetchval(SAME_REPAIR, str(binding.request_id), binding.order_id,
                             str(binding.assessment_id), [str(line) for line in binding.accepted_line_ids]):
            raise PublicError("job_already_open", "A care job for this repair is already open. See your care jobs.",
                              status=409)
        # The customer's own watch, held by the business for this job. It is never listed for sale.
        await tx.execute(
            """INSERT INTO l08_watches(id,listing_id,seller_id,organization_id,listing_revision,sale_mode,seller_type,
            auction_committed,is_demo) VALUES($1,$2,$3,$4,1,'fixed',$5,false,$6) ON CONFLICT(id) DO NOTHING""",
            binding.watch_id, self.listing_id, binding.actor_id, binding.organization_id,
            self.seller_type, self.sample,
        )

    async def decision(self, tx, binding, recovery=False):
        return CurrentJobDecision(
            binding=binding, state="authorized", seller_id=binding.actor_id, seller_type=self.seller_type,
            money=self.money, next_actor=binding.actor_id,
            next_review_at=datetime.now(timezone.utc) + timedelta(hours=12),
        )


def agreed(quote, quote_id, buyer):
    """The binding and money of an accepted quote, or a refusal that opens nothing."""
    try:
        if UUID(quote["id"]) != quote_id or UUID(quote["buyer_id"]) != buyer:
            raise HTTPException(404)
        decision = quote["decision"]
        if quote["state"] != "accepted" or not decision or decision["state"] != "accepted":
            raise PublicError("quote_not_accepted", "Agree to a current price first.", status=409)

        def own(item):
            return uuid5(SOURCE, f"{quote_id}:{item}")

        total, fee = decision["amounts"]["payable_minor"], decision["amounts"]["seller_commission_minor"]
        money = AcceptedMoney(
            order_kind="service_job", currency=quote["currency"], price_minor=total, buyer_fee_minor=0,
            seller_commission_minor=fee, seller_net_minor=decision["amounts"]["seller_net_minor"],
            shipping_minor=0, tax_minor=0, payable_minor=total, refundable_max_minor=total,
            # A separately accepted conditional return line: kept with the job, never part of the total.
            return_fee_minor=quote["return_fee_minor"] if decision["accepted_fee_lines"]["return_transport"] else None,
        )
        binding = JobBinding(
            operation_key=f"repair-quote.{quote_id}", actor_id=quote["author_id"],
            organization_id=quote["organization_id"], order_id=own("order"), watch_id=own("watch"),
            expected_revision=1, source_id=quote["source_id"], source_revision=quote["source_revision"],
            quote_id=quote_id, quote_revision=quote["revision"], policy_revision=quote["policy"]["revision"],
            order_kind="service_job", buyer_id=buyer, request_id=quote["source_id"],
            request_revision=quote["source_revision"], assessment_id=quote["assessment_id"],
            assessment_revision=quote["assessment_revision"], consent_revision=1, grant_id=own("grant"),
            grant_revision=1, accepted_terms_revision=quote["revision"],
            accepted_line_ids=decision["selected_line_ids"], total_minor=total,
        )
    except (KeyError, TypeError, ValueError):
        raise unavailable() from None
    return binding, money


@router.post("/jobs/from-quote")
async def open_job(body: Agreement, request: Request):
    person = (await principal(request)).actor
    if person.organization_id is not None:
        raise AccessDenied("A customer opens their own job")
    quote = await ask(request, "pricing", f"/v1/repair-quotes/{body.quote_id}")
    binding, money = agreed(quote, body.quote_id, person.subject_id)
    pool = request.app.state.pool
    prior = await pool.fetchrow("SELECT state FROM l08_orders WHERE id=$1", binding.order_id)
    if prior:
        return {"order_id": str(binding.order_id), "state": prior["state"], "created": False}
    business = await ask(request, "identity", f"/v1/businesses/{binding.organization_id}")
    seller_type = business.get("kind")
    if (business.get("id") != str(binding.organization_id) or business.get("state") != "active"
            or seller_type not in ("dealer", "brand") or "servicing" not in business.get("capabilities", [])):
        raise PublicError("business_unavailable", "This business is not taking care work right now.", status=409)
    # Refused when the request, its assessment or the chosen business changed after the customer agreed.
    # Pricing also holds the diagnosis for a moment, so neither can change while the job is written.
    await upstream(request, "pricing",
                   f"/internal/v3/quotes/{body.quote_id}/validation?buyer_id={person.subject_id}&job_hold=true",
                   service_auth=True)
    outcome = await allocate_job(pool, binding, request_id=request.state.request_id,
                                 authority=AcceptedPrice(
                                     money, seller_type, uuid5(SOURCE, f"{body.quote_id}:listing"),
                                     business.get("sample") is True))
    if outcome["status"] != "succeeded":
        raise PublicError("job_not_opened", "The job could not be opened. Reload your care jobs.", status=409)
    return {"order_id": str(binding.order_id), "state": outcome["order"]["state"], "created": True}
