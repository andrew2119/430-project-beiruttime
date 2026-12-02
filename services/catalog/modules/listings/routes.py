import json
import os
from uuid import UUID, uuid4, uuid5, NAMESPACE_URL
from fastapi import APIRouter, HTTPException, Request, Query
from bt_contracts.catalog.listings.v1 import CreateDraft, SaveDraft, Publish, WatchFacts, incomplete
from bt_contracts_core.errors import AccessDenied, PublicError
from bt_runtime.app.db import unit_of_work
from service_app.catalog_dependencies import log_publication_failure, publication_step
from .dependencies import principal, seller_scope, assert_owner, upstream, service_request
from .repository import dto, unpack, command_key, revision, check_revision, replay, remember, emit
from .quotes import publication_quote
from .eligibility import check_publication

router = APIRouter()


@router.post("/v1/seller/listings", status_code=201)
async def create(body: CreateDraft, request: Request):
    person = await principal(request)
    kind = seller_scope(person)
    if body.demo_key:
        if os.getenv("BT_ENVIRONMENT") != "demo":
            raise AccessDenied("Demo import is not enabled for this environment")
        seller_scope(person, "identity.listings.publish")
    label = ("Demonstration " if body.demo_key else "") + "private seller"
    if person.actor.organization_id:
        business = await upstream(request, "identity", "GET", f"/v1/businesses/{person.actor.organization_id}")
        if (
            not isinstance(business, dict)
            or business.get("id") != str(person.actor.organization_id)
            or business.get("kind") not in ("dealer", "brand")
            or not isinstance(business.get("capabilities"), list)
            or not isinstance(business.get("public_name"), str)
            or not business["public_name"].strip()
        ):
            raise PublicError(
                "identity_unavailable", "Official business details are temporarily unavailable.", status=503
            )
        if (
            business.get("state") != "active"
            or business.get("platform_onboarded") is not True
            or business.get("authenticated_business") is not True
            or "sales" not in business.get("capabilities", [])
        ):
            raise AccessDenied("An active official sales business is required")
        kind = business["kind"]
        label = ("Demonstration " if body.demo_key or business.get("sample") else "") + str(
            business.get("public_name") or kind
        )[:160]
    key = command_key(request)
    scope = f"create:{person.actor.subject_id}:{person.actor.organization_id}"
    payload = body.model_dump(mode="json")
    async with unit_of_work(request.app.state.pool, lock_key=scope) as tx:
        previous = await replay(tx, scope, key, payload)
        if previous is not None:
            return previous
        if body.demo_key and await tx.fetchval("SELECT id FROM catalog_listings WHERE demo_key=$1", body.demo_key):
            raise PublicError("demo_exists", "This demonstration record already exists.", status=409)
        row = await tx.fetchrow(
            """INSERT INTO catalog_listings(id,owner_subject_id,organization_id,seller_type,seller_label,
            physical_watch_id,facts,is_demo,demo_key) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9) RETURNING *""",
            uuid4(),
            person.actor.subject_id,
            person.actor.organization_id,
            kind,
            label,
            uuid4(),
            body.facts.model_dump_json(),
            bool(body.demo_key),
            body.demo_key,
        )
        await emit(tx, request, row, "draft-saved")
        answer = dto(row)
        await remember(tx, scope, key, payload, answer)
        return answer


@router.get("/v1/seller/listings")
async def own(request: Request, limit: int = Query(30, ge=1, le=50), before: UUID | None = None):
    person = await principal(request)
    seller_scope(person)
    async with request.app.state.pool.acquire() as tx:
        async with tx.transaction(isolation="repeatable_read", readonly=True):
            rows = await tx.fetch(
                """SELECT * FROM catalog_listings WHERE
              (($2::uuid IS NULL AND owner_subject_id=$1 AND organization_id IS NULL) OR organization_id=$2)
              AND ($3::uuid IS NULL OR (created_at,id) < (SELECT created_at,id FROM catalog_listings WHERE id=$3))
              ORDER BY created_at DESC,id DESC LIMIT $4""",
                person.actor.subject_id,
                person.actor.organization_id,
                before,
                limit + 1,
            )
            counts = await tx.fetchrow(
                """SELECT count(*) FILTER(WHERE status='draft') AS draft,
              count(*) FILTER(WHERE status='published') AS published,
              count(*) FILTER(WHERE status='publication_pending') AS publication_pending
              FROM catalog_listings WHERE (($2::uuid IS NULL AND owner_subject_id=$1 AND organization_id IS NULL) OR organization_id=$2)""",
                person.actor.subject_id,
                person.actor.organization_id,
            )
    return {
        "items": [dto(row) for row in rows[:limit]],
        "next_cursor": str(rows[limit - 1]["id"]) if len(rows) > limit else None,
        "counts": dict(counts),
    }


@router.get("/v1/seller/listings/{listing_id}")
async def get_owned(listing_id: UUID, request: Request):
    person = await principal(request)
    seller_scope(person)
    async with request.app.state.pool.acquire() as tx:
        row = await tx.fetchrow("SELECT * FROM catalog_listings WHERE id=$1", listing_id)
    assert_owner(row, person)
    return dto(row)


@router.put("/v1/seller/listings/{listing_id}")
async def save(listing_id: UUID, body: SaveDraft, request: Request):
    person = await principal(request)
    seller_scope(person)
    expected = revision(request)
    key = command_key(request)
    scope = f"save:{listing_id}:{person.actor.subject_id}"
    payload = {"revision": expected, **body.model_dump(mode="json")}
    async with unit_of_work(request.app.state.pool, lock_key=f"listing:{listing_id}") as tx:
        row = await tx.fetchrow("SELECT * FROM catalog_listings WHERE id=$1 FOR UPDATE", listing_id)
        assert_owner(row, person)
        previous = await replay(tx, scope, key, payload)
        if previous is not None:
            return previous
        check_revision(row, expected)
        if row["status"] != "draft":
            raise PublicError("listing_frozen", "Only a draft can be edited.", status=409)
        # A draft that was listed before keeps how it was sold: Orders knows the watch that way.
        if row["published_at"] is not None:
            listed = row["facts"] if isinstance(row["facts"], dict) else json.loads(row["facts"])
            if listed["sale_mode"] != body.facts.sale_mode:
                raise PublicError(
                    "sale_mode_fixed", "A relisted watch keeps its sale method.", status=409
                )
        row = await tx.fetchrow(
            "UPDATE catalog_listings SET facts=$2::jsonb,revision=revision+1,updated_at=now() WHERE id=$1 RETURNING *",
            listing_id,
            body.facts.model_dump_json(),
        )
        await emit(tx, request, row, "draft-saved")
        answer = dto(row)
        await remember(tx, scope, key, payload, answer)
        return answer


async def settle_publication_review(request, row, operation, person):
    publication_step(request, "registration_abort", "orders")
    binding = {"operation_id": str(operation["id"]), "listing_id": str(row["id"]),
               "actor_id": str(operation["actor_id"]),
               "organization_id": str(row["organization_id"]) if row["organization_id"] else None,
               "watch_id": str(row["physical_watch_id"]),
               "listing_revision": operation["base_revision"] + 1}
    value = await service_request(
        request, "orders", "POST", "/internal/v1/watches/registration-abort",
        headers={"Idempotency-Key": str(operation["id"])}, json=binding,
    )
    if not isinstance(value, dict) or any(value.get(key) != item for key, item in binding.items()) or value.get("status") != "aborted":
        raise PublicError("registration_pending", "Retry the original publication to settle registration.", status=503)
    publication_step(request, "settle_abort")
    async with unit_of_work(request.app.state.pool, lock_key=f"listing:{row['id']}") as tx:
        current = await tx.fetchrow("SELECT * FROM catalog_listings WHERE id=$1 FOR UPDATE", row["id"])
        assert_owner(current, person)
        retained = await tx.fetchrow("SELECT * FROM catalog_publications WHERE listing_id=$1", row["id"])
        if retained and retained["id"] == operation["id"] and current["status"] == "publication_pending" and current["revision"] == operation["base_revision"]:
            await tx.execute("DELETE FROM catalog_publications WHERE id=$1 AND review_denied", operation["id"])
            await tx.execute("UPDATE catalog_listings SET status='draft',revision=revision+1,fee_snapshot=NULL,rules_version=NULL,updated_at=now() WHERE id=$1", row["id"])
    raise PublicError("stale_revision", "Publication was denied. Review the current draft before correcting it.", status=409)


async def publication_review(request, row, operation, person):
    publication_step(request, "eligibility", "identity")
    try:
        await check_publication(request, row, str(operation["id"]), person.actor.subject_id)
    except PublicError as error:
        if error.code != "publication_review_denied":
            raise
        publication_step(request, "record_review_denial")
        async with unit_of_work(request.app.state.pool, lock_key=f"listing:{row['id']}") as tx:
            current = await tx.fetchrow("SELECT * FROM catalog_listings WHERE id=$1 FOR UPDATE", row["id"])
            if current["status"] != "publication_pending" or current["revision"] != operation["base_revision"]:
                raise error
            await tx.execute("UPDATE catalog_publications SET review_denied=true WHERE id=$1 AND status='pending'", operation["id"])
        await settle_publication_review(request, row, operation, person)


@router.post("/v1/seller/listings/{listing_id}/publish")
async def publish(listing_id: UUID, body: Publish, request: Request):
    publication_step(request, "authorize", "identity")
    try:
        return await publish_listing(listing_id, body, request)
    except PublicError as error:
        log_publication_failure(request, error.status, error.code)
        raise
    except HTTPException as error:
        log_publication_failure(request, error.status_code)
        raise
    except AccessDenied:
        # The runtime turns scope and ownership denials into 403, not outages.
        raise
    except Exception:
        log_publication_failure(request, 500)
        raise


async def publish_listing(listing_id: UUID, body: Publish, request: Request):
    person = await principal(request)
    seller_scope(person, "identity.listings.publish")
    publication_step(request, "preview")
    expected = revision(request)
    key = command_key(request)
    scope = f"publish:{listing_id}:{person.actor.subject_id}"
    payload = {"revision": expected, **body.model_dump(mode="json")}
    async with request.app.state.pool.acquire() as tx:
        preview = await tx.fetchrow("SELECT * FROM catalog_listings WHERE id=$1", listing_id)
    assert_owner(preview, person)
    if preview["is_hidden"]:
        raise PublicError("listing_moderated", "This listing is not currently eligible for publication.", status=403)
    # An invalid quote must not strand an otherwise editable draft. A prepared
    # operation retains its accepted snapshot while retrying an ambiguous fence.
    quote = unpack(preview["fee_snapshot"]) if preview["status"] != "draft" else None
    if quote is None:
        # Report incomplete facts before consulting an optional quote reference.
        missing = incomplete(WatchFacts.model_validate(unpack(preview["facts"])), len(preview["photo_ids"]))
        if missing:
            raise PublicError(
                "listing_incomplete",
                "Complete the highlighted steps before publishing.",
                status=422,
                details={"fields": missing},
            )
        publication_step(request, "read_quote", "pricing")
        quote = await upstream(request, "pricing", "GET", f"/v1/quotes/{body.fee_quote_id}")
    publication_step(request, "read_publication")
    async with request.app.state.pool.acquire() as tx:
        retained = await tx.fetchrow("SELECT * FROM catalog_publications WHERE listing_id=$1", listing_id)
    if retained and retained["review_denied"]:
        await settle_publication_review(request, preview, retained, person)
    publication_id = retained["id"] if retained else uuid5(NAMESPACE_URL, f"listing-publication:{listing_id}:{person.actor.subject_id}:{key}")
    if preview["status"] != "published":
        if retained:
            await publication_review(request, preview, retained, person)
        else:
            publication_step(request, "eligibility", "identity")
            await check_publication(request, preview, str(publication_id), person.actor.subject_id)
    # Freeze first, release SQL locks before remote work. Retrying resumes the SAME
    # Orders registration identity; ambiguous upstream results can never free a fence.
    publication_step(request, "prepare")
    async with unit_of_work(request.app.state.pool, lock_key=f"listing:{listing_id}") as tx:
        row = await tx.fetchrow("SELECT * FROM catalog_listings WHERE id=$1 FOR UPDATE", listing_id)
        assert_owner(row, person)
        previous = await replay(tx, scope, key, payload)
        if previous is not None:
            return previous
        operation = await tx.fetchrow("SELECT * FROM catalog_publications WHERE listing_id=$1", listing_id)
        if operation:
            if unpack(operation["request"]) != body.model_dump(mode="json") or operation["base_revision"] != expected:
                raise PublicError("publication_in_progress", "Resume the original publication request.", status=409)
            if row["status"] == "published":
                return dto(row)
            # A durable prepared decision keeps its original accepted terms when
            # an ambiguous Orders result is retried, without extending a quote.
            quote = publication_quote(
                unpack(row["fee_snapshot"]),
                body=body,
                row=row,
                owner_id=operation["actor_id"],
                accepted_at=operation["created_at"],
            )
        else:
            check_revision(row, expected)
            facts = WatchFacts.model_validate(unpack(row["facts"]))
            missing = incomplete(facts, len(row["photo_ids"]))
            if missing:
                raise PublicError(
                    "listing_incomplete",
                    "Complete the highlighted steps before publishing.",
                    status=422,
                    details={"fields": missing},
                )
            if row["status"] != "draft":
                raise PublicError("listing_frozen", "Listing cannot be published.", status=409)
            quote = publication_quote(
                quote,
                body=body,
                row=row,
                owner_id=person.actor.subject_id,
                accepted_at=await tx.fetchval("SELECT clock_timestamp()"),
            )
            operation = await tx.fetchrow(
                """INSERT INTO catalog_publications(id,listing_id,actor_id,base_revision,request)
                VALUES($1,$2,$3,$4,$5::jsonb) RETURNING *""",
                publication_id,
                listing_id,
                person.actor.subject_id,
                expected,
                body.model_dump_json(),
            )
            row = await tx.fetchrow(
                "UPDATE catalog_listings SET status='publication_pending',fee_snapshot=$2::jsonb,rules_version=$3,updated_at=now() WHERE id=$1 RETURNING *",
                listing_id,
                json.dumps(quote),
                body.rules_version,
            )
    facts = unpack(row["facts"])
    sale_mode = {"fixed_price": "fixed", "auction": "auction", "offer": "seller_base"}[facts["sale_mode"]]
    await publication_review(request, row, operation, person)
    publication_step(request, "register_watch", "orders")
    registered = await service_request(
        request,
        "orders",
        "POST",
        "/internal/v1/watches/register",
        headers={"Idempotency-Key": str(operation["id"])},
        json={
            "watch_id": str(row["physical_watch_id"]),
            "listing_id": str(listing_id),
            "listing_revision": expected + 1,
            "sale_mode": sale_mode,
            "is_demo": row["is_demo"],
            "seller_id": str(row["owner_subject_id"]),
            "organization_id": str(row["organization_id"]) if row["organization_id"] else None,
        },
    )
    # Orders commands return a retained command outcome containing the minimal
    # watch projection. A transport 200 or a denied outcome is never a fence.
    registration = registered.get("watch") if isinstance(registered, dict) else None
    if (
        not isinstance(registration, dict)
        or registered.get("status") != "succeeded"
        or registered.get("resource_id") != str(row["physical_watch_id"])
        or registration.get("is_demo") is not row["is_demo"]
        or registration.get("status") != "available"
        or registration.get("watch_id") != str(row["physical_watch_id"])
        or registration.get("listing_id") != str(listing_id)
        or registration.get("sale_mode") != sale_mode
        or type(registration.get("revision")) is not int
        or registration["revision"] < 1
    ):
        raise PublicError(
            "registration_pending", "Physical watch registration is not confirmed. Retry this operation.", status=503
        )
    # Keep only the immutable registration proof, never buyer data or a stale
    # availability status. Current availability always belongs to Orders.
    registration = {name: registration[name] for name in ("watch_id", "listing_id", "sale_mode", "revision")}
    await publication_review(request, row, operation, person)
    # Refresh authorization after the network gap, before making a public projection.
    publication_step(request, "reauthorize", "identity")
    person = await principal(request)
    seller_scope(person, "identity.listings.publish")
    publication_step(request, "commit")
    async with unit_of_work(request.app.state.pool, lock_key=f"listing:{listing_id}") as tx:
        current = await tx.fetchrow("SELECT * FROM catalog_listings WHERE id=$1 FOR UPDATE", listing_id)
        assert_owner(current, person)
        if current["is_hidden"]:
            raise PublicError(
                "listing_moderated", "This listing is not currently eligible for publication.", status=403
            )
        if current["status"] == "published":
            return dto(current)
        retained = await tx.fetchrow("SELECT * FROM catalog_publications WHERE listing_id=$1", listing_id)
        if not retained or retained["id"] != operation["id"] or retained["review_denied"]:
            raise PublicError("registration_pending", "Retry the original publication to settle registration.", status=503)
        if current["revision"] != expected or current["status"] != "publication_pending":
            raise PublicError("stale_revision", "The listing revision changed.", status=409)
        row = await tx.fetchrow(
            """UPDATE catalog_listings SET status='published',revision=revision+1,published_at=now(),updated_at=now(),
            registration=$2::jsonb,fee_snapshot=$3::jsonb,rules_version=$4 WHERE id=$1 RETURNING *""",
            listing_id,
            json.dumps(registration),
            json.dumps(quote),
            body.rules_version,
        )
        await tx.execute("UPDATE catalog_publications SET status='succeeded' WHERE listing_id=$1", listing_id)
        await emit(tx, request, row, "published")
        answer = dto(row)
        await remember(tx, scope, key, payload, answer)
        return answer


@router.get("/v1/listings/{listing_id}/report-subject")
async def report_subject(listing_id: UUID, request: Request):
    person = await principal(request)
    async with request.app.state.pool.acquire() as tx:
        row = await tx.fetchrow("SELECT * FROM catalog_listings WHERE id=$1 AND status='published'", listing_id)
    if row is None:
        raise PublicError("not_found", "Listing not found.", status=404)
    if row["is_hidden"]:
        owner = (
            row["organization_id"] is None
            and person.actor.organization_id is None
            and row["owner_subject_id"] == person.actor.subject_id
        )
        if row["organization_id"] == person.actor.organization_id and row["organization_id"] is not None:
            seller_scope(person, "identity.listings.publish")
            owner = True
        if not owner:
            orders = await upstream(request, "orders", "GET", "/v1/orders")
            records = orders.get("items") if isinstance(orders, dict) else None
            if not isinstance(records, list):
                raise PublicError(
                    "orders_unavailable", "Transaction participation is temporarily unavailable.", status=503
                )
            party = person.actor.organization_id is None and any(
                isinstance(item, dict)
                and item.get("watch_id") == str(row["physical_watch_id"])
                and item.get("buyer_id") == str(person.actor.subject_id)
                for item in records
            )
            if not party:
                raise AccessDenied("Hidden listing is limited to its current transaction parties")
    return {
        "id": str(row["id"]),
        "seller_id": str(row["owner_subject_id"]),
        "organization_id": str(row["organization_id"]) if row["organization_id"] else None,
    }


POSSESSION_REVIEW = ("identity.private-seller.assign", "identity.private-seller.review")


@router.get("/v1/operator/possession-listings")
async def possession_listings(request: Request, ids: str = Query(..., max_length=1900)):
    """Titles and watch references of private listings on the possession review desk."""
    person = await principal(request)
    if person.actor.organization_id or not any(item in person.permissions for item in POSSESSION_REVIEW):
        raise AccessDenied("Current possession review permission required")
    try:
        wanted = sorted({UUID(item) for item in ids.split(",")})
    except ValueError:
        raise PublicError("invalid_listing", "Choose valid listings.", status=422) from None
    if not 1 <= len(wanted) <= 50:
        raise PublicError("invalid_listing", "Choose between 1 and 50 listings.", status=422)
    async with request.app.state.pool.acquire() as tx:
        rows = await tx.fetch(
            "SELECT id,revision,status,physical_watch_id,facts FROM catalog_listings"
            " WHERE id=ANY($1::uuid[]) AND organization_id IS NULL ORDER BY id",
            wanted,
        )
    items = []
    for row in rows:
        watch = unpack(row["facts"]) or {}
        items.append(dict(id=str(row["id"]), revision=row["revision"], status=row["status"],
                          watch_id=str(row["physical_watch_id"]), brand=watch.get("brand"),
                          model=watch.get("model"), reference=watch.get("reference")))
    return {"items": items}


@router.get("/v1/buyer/owned-watch-titles")
async def owned_watch_titles(request: Request, ids: str = Query(..., max_length=1900)):
    """Brand, model and reference of the listings whose physical watch the signed-in person bought.

    Whatever a listing's status, its facts stay in Catalog, so a watch no longer on sale can still be named.
    A listing the person did not buy is left out, never refused, so the answer reveals nothing about it.
    """
    person = await principal(request)
    if person.actor.organization_id is not None:
        raise AccessDenied("Personal purchases only")
    try:
        wanted = sorted({UUID(item) for item in ids.split(",")})
    except ValueError:
        raise PublicError("invalid_listing", "Choose valid listings.", status=422) from None
    if not 1 <= len(wanted) <= 50:
        raise PublicError("invalid_listing", "Choose between 1 and 50 listings.", status=422)
    orders = await upstream(request, "orders", "GET", "/v1/orders")
    records = orders.get("items") if isinstance(orders, dict) else None
    if not isinstance(records, list):
        raise PublicError("orders_unavailable", "Purchases are temporarily unavailable.", status=503)
    bought = {
        item.get("watch_id")
        for item in records
        if isinstance(item, dict) and item.get("buyer_id") == str(person.actor.subject_id)
    }
    async with request.app.state.pool.acquire() as tx:
        rows = await tx.fetch(
            "SELECT id,physical_watch_id,facts FROM catalog_listings WHERE id=ANY($1::uuid[]) ORDER BY id", wanted
        )
    items = []
    for row in rows:
        if str(row["physical_watch_id"]) not in bought:
            continue
        watch = unpack(row["facts"]) or {}
        items.append(dict(id=str(row["id"]), brand=watch.get("brand"), model=watch.get("model"),
                          reference=watch.get("reference")))
    return {"items": items}


@router.get("/v1/listings/{listing_id}/publication")
async def publication(listing_id: UUID, request: Request):
    # A minimal public, canonical publication proof for downstream sale commands.
    async with request.app.state.pool.acquire() as tx:
        row = await tx.fetchrow(
            "SELECT * FROM catalog_listings WHERE id=$1 AND status='published' AND NOT is_hidden", listing_id
        )
    if row is None:
        raise PublicError("not_found", "Listing not found.", status=404)
    return dto(row, public=True)
