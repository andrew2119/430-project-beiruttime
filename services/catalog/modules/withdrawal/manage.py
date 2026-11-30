"""A seller pauses, resumes or relists their own listing.

A pause hides the listing here first, so no edit or withdrawal can start while Orders is
being asked to hold the watch. If Orders refuses, the listing goes back as it was. If the
answer is lost, the listing stays paused and either Pause or Resume finishes the work.

Orders stays the only authority over the physical watch. A pause holds the watch with the
same guarded commitment an edit uses, so a watch with an order, a reservation or a live
auction is refused there, and nobody can reserve it while it is paused. Each Orders command
is bound to the listing revision, so a seller who retries after a lost answer finishes the
same change instead of starting another.
"""

from uuid import NAMESPACE_URL, UUID, uuid5
from fastapi import APIRouter, Request
from bt_contracts_core.errors import PublicError
from bt_runtime.app.db import unit_of_work
from service_app.catalog_dependencies import assert_owner, service_request
from service_app.listing_repository import check_revision, dto, emit, remember, replay

from .routes import command_headers, owned, source_locked

router = APIRouter(tags=["listing-management-v1"])


def pause_source(listing_id, published_revision):
    return uuid5(NAMESPACE_URL, f"listing-pause:{listing_id}:{published_revision}")


def committed():
    return PublicError(
        "listing_committed",
        "An order, reservation, bid or auction holds this watch, so the listing cannot be changed now.",
        status=409,
    )


async def watch_fact(request, row):
    watch = await service_request(
        request, "orders", "GET", f"/internal/v2/watches/{row['physical_watch_id']}"
    )
    if (
        not isinstance(watch, dict)
        or watch.get("watch_id") != str(row["physical_watch_id"])
        or watch.get("listing_id") != str(row["id"])
        or type(watch.get("listing_revision")) is not int
        or type(watch.get("revision")) is not int
    ):
        raise PublicError(
            "orders_unavailable", "The watch could not be checked. Try again.", status=503
        )
    return watch


async def orders_command(request, path, key, body, *, status, source):
    value = await service_request(
        request, "orders", "POST", path, headers={"Idempotency-Key": key}, json=body
    )
    if isinstance(value, dict) and value.get("status") == "denied":
        raise committed()
    watch = value.get("watch") if isinstance(value, dict) else None
    if (
        not isinstance(watch, dict)
        or value.get("status") != "succeeded"
        or watch.get("status") != status
        or watch.get("source_id") != source
    ):
        raise PublicError(
            "orders_unavailable", "The change is not confirmed. Try it again.", status=503
        )


async def begin(request, listing_id, action, ready):
    """Authorize, answer a replay, and require a listing state the action can start from."""
    person, _ = await owned(request, listing_id)
    key, expected = command_headers(request)
    scope = f"{action}:{listing_id}:{person.actor.subject_id}"
    payload = {"revision": expected}
    async with unit_of_work(request.app.state.pool, lock_key=f"listing:{listing_id}") as tx:
        row = await source_locked(tx, listing_id)
        assert_owner(row, person)
        previous = await replay(tx, scope, key, payload)
        if previous is None:
            ready(row, expected)
    return person, row, previous, (scope, key, payload, expected)


def check_state(row, expected, required):
    check_revision(row, expected)
    if row["status"] != required:
        raise PublicError(
            "listing_not_available", f"Only a {required} listing can be changed this way.", status=409
        )


def from_state(required):
    return lambda row, expected: check_state(row, expected, required)


def held_by_pause(row, expected):
    return row["status"] == "paused" and row["revision"] == expected + 1


def can_pause(row, expected):
    # An earlier try may have hidden the listing without hearing back from Orders.
    if not held_by_pause(row, expected):
        check_state(row, expected, "published")


def still_paused(row, expected):
    if not held_by_pause(row, expected):
        raise PublicError("stale_revision", "This listing changed. Reload before saving.", status=409)


async def finish(request, listing_id, command, ready, change, *, event=None):
    """Apply the local change once, after the listing is checked again under its lock."""
    scope, key, payload, expected = command
    # Authorization may have changed while Orders was answering.
    person, _ = await owned(request, listing_id)
    async with unit_of_work(request.app.state.pool, lock_key=f"listing:{listing_id}") as tx:
        row = await source_locked(tx, listing_id)
        assert_owner(row, person)
        previous = await replay(tx, scope, key, payload)
        if previous is not None:
            return previous
        ready(row, expected)
        row = await change(tx, row)
        await tx.execute(
            """INSERT INTO l13_withdrawal_audit(listing_id,actor_id,organization_id,reason,state,listing_revision)
            VALUES($1,$2,$3,$4,$5,$6)""",
            listing_id,
            person.actor.subject_id,
            person.actor.organization_id,
            "Seller " + scope.split(":", 1)[0],
            row["status"],
            row["revision"],
        )
        if event:
            await emit(tx, request, row, event)
        answer = dto(row)
        await remember(tx, scope, key, payload, answer)
        return answer


async def enter_pause(request, person, listing_id, expected):
    """Hide the listing before Orders is asked, so nothing else can start from published."""
    async with unit_of_work(request.app.state.pool, lock_key=f"listing:{listing_id}") as tx:
        row = await source_locked(tx, listing_id)
        assert_owner(row, person)
        if held_by_pause(row, expected):
            return
        check_state(row, expected, "published")
        await tx.execute(
            """UPDATE catalog_listings SET status='paused',revision=revision+1,updated_at=clock_timestamp()
            WHERE id=$1""",
            listing_id,
        )


async def undo_pause(request, listing_id, published):
    """Orders does not hold the watch for this pause, so the listing is as it was before."""
    async with unit_of_work(request.app.state.pool, lock_key=f"listing:{listing_id}") as tx:
        await tx.execute(
            """UPDATE catalog_listings SET status='published',revision=$2,updated_at=clock_timestamp()
            WHERE id=$1 AND status='paused' AND revision=$2+1""",
            listing_id,
            published,
        )


async def hold(request, row, published, watch):
    """The same key and body for every try of one pause, so a late copy cannot hold it again."""
    listing_id = row["id"]
    source = str(pause_source(listing_id, published))
    key = f"pause:{listing_id}:{published}:{watch['revision']}"
    try:
        await orders_command(
            request,
            "/internal/v2/commitments",
            key,
            {
                "operation_key": key,
                "watch_id": str(row["physical_watch_id"]),
                "listing_id": str(listing_id),
                "listing_revision": published,
                "expected_revision": watch["revision"],
                "source_id": source,
                "kind": "edit",
                "reason": "Seller paused the listing",
            },
            status="editing",
            source=source,
        )
    except PublicError as error:
        # Another try of this pause may hold the watch by now; only an unheld one goes back.
        if error.code == "listing_committed" and not pause_holds(
            await watch_fact(request, row), listing_id, published
        ):
            await undo_pause(request, listing_id, published)
        raise


def pause_holds(watch, listing_id, published):
    return (
        watch.get("status") == "editing"
        and watch.get("source_id") == str(pause_source(listing_id, published))
        and watch["listing_revision"] == published
    )


@router.post("/v1/seller/listings/{listing_id}/pause")
async def pause(listing_id: UUID, request: Request):
    person, row, previous, command = await begin(request, listing_id, "pause", can_pause)
    if previous is not None:
        return previous
    expected = command[3]
    watch = await watch_fact(request, row)
    if watch["listing_revision"] != expected:
        raise committed()
    held = pause_holds(watch, listing_id, expected)
    if not held and watch.get("status") != "available":
        await undo_pause(request, listing_id, expected)
        raise committed()
    await enter_pause(request, person, listing_id, expected)
    if not held:
        await hold(request, row, expected, watch)

    async def change(tx, current):
        return current

    # No event: the public view and publication read already hide anything not published.
    return await finish(request, listing_id, command, still_paused, change)


@router.post("/v1/seller/listings/{listing_id}/resume")
async def resume(listing_id: UUID, request: Request):
    _, row, previous, command = await begin(request, listing_id, "resume", from_state("paused"))
    if previous is not None:
        return previous
    if row["is_hidden"]:
        raise PublicError(
            "listing_moderated", "This listing is not currently eligible for publication.", status=403
        )
    expected = command[3]
    published = expected - 1
    source = str(pause_source(listing_id, published))
    watch = await watch_fact(request, row)
    # Already released at this revision: an earlier answer was lost before it was saved.
    if not (watch.get("status") == "available" and watch["listing_revision"] == expected):
        if watch["listing_revision"] != published:
            raise committed()
        if watch.get("status") == "available":
            # The pause never reached Orders. Taking its hold now also spends its key.
            await hold(request, row, published, watch)
        elif not pause_holds(watch, listing_id, published):
            await undo_pause(request, listing_id, published)
            raise committed()
        key = f"resume:{listing_id}:{expected}"
        await orders_command(
            request,
            f"/internal/v2/watches/{row['physical_watch_id']}/edit-complete",
            key,
            {"operation_key": key, "source_id": source, "listing_revision": expected},
            status="available",
            source=None,
        )

    async def change(tx, current):
        if current["is_hidden"]:
            raise PublicError(
                "listing_moderated", "This listing is not currently eligible for publication.", status=403
            )
        # The revision the pause set is the one Orders now holds, so it does not move again.
        return await tx.fetchrow(
            """UPDATE catalog_listings SET status='published',updated_at=clock_timestamp()
            WHERE id=$1 RETURNING *""",
            listing_id,
        )

    return await finish(request, listing_id, command, from_state("paused"), change, event="published")


@router.post("/v1/seller/listings/{listing_id}/relist")
async def relist(listing_id: UUID, request: Request):
    _, row, previous, command = await begin(request, listing_id, "relist", from_state("withdrawn"))
    if previous is not None:
        return previous
    watch = await watch_fact(request, row)
    if watch.get("status") != "withdrawn":
        raise committed()

    async def change(tx, current):
        # The finished publication belongs to the earlier run; the draft is published afresh.
        await tx.execute("DELETE FROM catalog_publications WHERE listing_id=$1", listing_id)
        return await tx.fetchrow(
            """UPDATE catalog_listings SET status='draft',revision=revision+1,fee_snapshot=NULL,
            rules_version=NULL,registration=NULL,updated_at=clock_timestamp()
            WHERE id=$1 RETURNING *""",
            listing_id,
        )

    return await finish(
        request, listing_id, command, from_state("withdrawn"), change, event="draft-saved"
    )
