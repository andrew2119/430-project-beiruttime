from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from pydantic import ValidationError

from .conftest import DATA, NOW, JournalFixture
from o07_releases.contracts import Command, Context, Operation, Snapshot
from o07_releases.policy import conditions
from o07_releases.service import Denied, Releases


@pytest.mark.asyncio
async def test_net_once_and_durable_restart(service, journal, command, context):
    pending = await service.submit(command)
    assert pending.state == "pending"
    assert (pending.gross_minor, pending.fee_minor, pending.net_minor) == (500000, 25000, 475000)
    assert await service.submit(command) == pending
    journal.db.close()
    journal.db = JournalFixture(journal.path).db
    restarted = Releases(journal, clock=lambda: NOW)
    assert await restarted.lookup(context, command.operation_id) == pending
    paid = await restarted.recover(context, command.operation_id)
    assert paid.state == "paid_out" and paid.simulated
    assert await restarted.submit(command) == paid
    assert await restarted.recover(context, command.operation_id) == paid
    assert journal.db.execute("SELECT count(*) FROM outbox").fetchone()[0] == 1
    assert journal.db.execute("SELECT count(*) FROM inbox").fetchone()[0] == 1


@pytest.mark.parametrize("field,value,reason", [
    ("payment_state", "pending", "payment_not_held"),
    ("payment_state", "unpaid", "payment_not_held"),
    ("payment_operation_id", None, "payment_not_held"),
    ("payment_revision", None, "payment_not_held"),
    ("held_principal_minor", 0, "principal_unavailable"),
    ("refund_reserved_minor", 1, "refund_active"),
    ("refunded_minor", 1, "refund_active"),
    ("accepted_economics", False, "economics_unaccepted"),
    ("accepted_fee_line", False, "economics_unaccepted"),
    ("dispute_window_hours", 71, "economics_unaccepted"),
    ("recipient_verified", False, "recipient_unverified"),
    ("recipient_owner_id", uuid4(), "recipient_unverified"),
    ("inspection_current", False, "inspection_required"),
    ("inspection_pass", False, "inspection_required"),
    ("inspection_independent", False, "inspection_required"),
    ("inspection_actual_custody", False, "inspection_required"),
    ("sources_current", False, "sources_unavailable"),
    ("hold_state", "held", "hold_active"),
    ("hold_state", "unknown", "hold_unknown"),
    ("receipt", None, "receipt_required"),
])
@pytest.mark.asyncio
async def test_missing_facts_never_reserve(service, journal, command, field, value, reason):
    journal.set_source(journal.source.model_copy(update={field: value}))
    result = await service.submit(command)
    assert result.state == "denied" and reason in result.missing
    assert journal.db.execute("SELECT count(*) FROM outbox").fetchone()[0] == 0


@pytest.mark.parametrize("delta,open_window", [(-1, True), (0, False), (1, False)])
@pytest.mark.parametrize("hours", [72, 96, 168])
def test_full_window_boundary(journal, delta, open_window, hours):
    source = journal.source.model_copy(update={"dispute_window_hours": hours})
    now = source.receipt.received_at + timedelta(hours=hours, microseconds=delta)
    assert ("window_open" in conditions(source, now)) is open_window


@pytest.mark.parametrize("change", [
    {"kind": "dispatch"}, {"approved": False}, {"order_id": uuid4()}, {"watch_id": uuid4()},
    {"watch_revision": 3}, {"authorized_recipient": uuid4()}, {"recipient": uuid4()},
    {"received_at": NOW+timedelta(seconds=1)},
])
def test_receipt_must_be_actual_current_and_authorized(journal, change):
    source = journal.source
    source = source.model_copy(update={"receipt": source.receipt.model_copy(update=change)})
    assert "receipt_required" in conditions(source, NOW)


@pytest.mark.parametrize("kind", ["dealer_watch", "brand_watch", "service", "customization"])
@pytest.mark.asyncio
async def test_business_routes(service, journal, command, kind):
    job = kind in ("service", "customization")
    people = [uuid4(), uuid4(), uuid4()]
    source = journal.source.model_copy(update={
        "kind": kind, "inspection_pass": False, "inspection_current": False,
        "dispute_window_hours": 168, "assurance_current": not job,
        "buyer_fee_minor": 0 if job else 15000, "total_minor": 500000 if job else 515000,
        "quality_current": job, "quality_pass": job, "quality_actual_tests": job,
        "quality_fit_checked": job, "quality_returned_parts_checked": job,
        "assessor_id": people[0], "approver_id": people[1], "quality_reviewer_id": people[2],
    })
    journal.set_source(source)
    journal.now = source.receipt.received_at + timedelta(hours=168)
    result = await service.submit(command)
    assert result.state == "pending" and result.net_minor == 475000
    reason = "quality_required" if job else "assurance_required"
    changed = source.model_copy(update={"quality_pass": False, "assurance_current": False})
    assert reason in conditions(changed, journal.now)


@pytest.mark.parametrize("field", ["quality_current", "quality_pass", "quality_actual_tests",
                                    "quality_fit_checked", "quality_returned_parts_checked"])
def test_job_checks_and_independence(journal, field):
    a, b, c = uuid4(), uuid4(), uuid4()
    source = journal.source.model_copy(update={
        "kind": "service", "quality_current": True, "quality_pass": True, "quality_actual_tests": True,
        "quality_fit_checked": True, "quality_returned_parts_checked": True,
        "assessor_id": a, "approver_id": b, "quality_reviewer_id": c,
        "dispute_window_hours": 168, "buyer_fee_minor": 0, "total_minor": 500000,
    })
    now = NOW + timedelta(days=7)
    assert conditions(source, now) == ()
    assert "quality_required" in conditions(source.model_copy(update={field: False}), now)
    assert "quality_required" in conditions(source.model_copy(update={"quality_reviewer_id": a}), now)


@pytest.mark.asyncio
async def test_stale_scope_revocation_and_conflicting_duplicate(service, journal, command, context):
    stale = await service.submit(command.model_copy(update={"expected_revision": 6}))
    assert stale.missing == ("stale_revision",)
    with pytest.raises(Denied):
        await service.submit(command)
    other = command.model_copy(update={"operation_id": uuid4(), "organization_id": uuid4()})
    with pytest.raises(Denied):
        await service.submit(other)
    journal.allowed = False
    with pytest.raises(Denied):
        await service.current(context, command.subject_id)
    with pytest.raises(Denied):
        await service.lookup(context, command.operation_id)


@pytest.mark.parametrize("field", ["watch_id", "quote_id", "quote_revision", "policy_revision",
                                    "recipient_id", "recipient_revision"])
@pytest.mark.asyncio
async def test_bound_command(service, command, field):
    value = uuid4() if field.endswith("_id") else 99
    result = await service.submit(command.model_copy(update={field: value}))
    assert "binding_changed" in result.missing


@pytest.mark.asyncio
async def test_hold_race_rechecks_under_fence(service, journal, command, context):
    assert (await service.current(context, command.subject_id)).missing == ()
    journal.before_reserve = lambda: journal.set_source(journal.source.model_copy(update={"hold_state": "held"}))
    result = await service.submit(command)
    assert result.state == "denied" and "hold_active" in result.missing


@pytest.mark.asyncio
async def test_unknown_response_recovers_same_recipient(service, journal, command, context):
    journal.lose_response = True
    unknown = await service.submit(command)
    assert unknown.state == "pending" and unknown.pending_reason == "response_unknown"
    journal.set_source(journal.source.model_copy(update={"recipient_id": uuid4(), "recipient_revision": 4}))
    assert (await service.submit(command)).recipient_id == command.recipient_id
    redirected = command.model_copy(update={"recipient_id": journal.source.recipient_id, "recipient_revision": 4})
    with pytest.raises(Denied):
        await service.submit(redirected)
    second = redirected.model_copy(update={"operation_id": uuid4(), "expected_revision": journal.source.revision})
    assert "release_exists" in (await service.submit(second)).missing
    paid = await service.recover(context, command.operation_id)
    assert paid.recipient_id == command.recipient_id and paid.state == "paid_out"


@pytest.mark.asyncio
async def test_failed_transfer_stays_reserved(service, journal, command, context):
    await service.submit(command)
    journal.outcome = "declined"
    failed = await service.recover(context, command.operation_id)
    assert failed.state == "pending" and failed.pending_reason == "transfer_failed"
    assert journal.source.active_release_operation_id == command.operation_id
    assert journal.db.execute("SELECT count(*) FROM outbox").fetchone()[0] == 1


@pytest.mark.parametrize("value", [-1, 0.5, float("inf"), True, 9_007_199_254_740_992])
def test_money_rejects_invalid(value):
    with pytest.raises(ValidationError):
        Snapshot.model_validate({**DATA["source"], "principal_minor": value})


def test_contract_fixtures():
    for name in ("success", "denied", "stale", "lost_response", "transfer_pending"):
        Operation.model_validate(DATA[name])
    with pytest.raises(ValidationError):
        Snapshot.model_validate({**DATA["source"], "currency": "EUR"})
    with pytest.raises(ValidationError):
        Snapshot.model_validate({**DATA["source"], "receipt": {**DATA["source"]["receipt"],
                                                             "received_at": "2026-11-01T12:00:00"}})
    with pytest.raises(ValidationError):
        Command.model_validate({**DATA["command"], "net_minor": 1})


@pytest.mark.asyncio
async def test_real_deadline_returns_unknown_without_new_reference(journal, command):
    import asyncio
    async def never_returns(*args):
        await asyncio.Event().wait()
    journal.reserve = never_returns
    service = Releases(journal, clock=lambda: NOW, timeout=0.01)
    result = await service.submit(command)
    assert result.operation_id == command.operation_id
    assert result.state == "pending" and result.pending_reason == "response_unknown"
    assert journal.db.execute("SELECT count(*) FROM outbox").fetchone()[0] == 0


@pytest.mark.asyncio
async def test_retained_fee_is_never_recalculated(service, journal, command):
    journal.set_source(journal.source.model_copy(update={"business_fee_minor": 12345}))
    result = await service.submit(command)
    assert result.fee_minor == 12345 and result.net_minor == 487655


@pytest.mark.asyncio
async def test_cross_account_operation_reads_and_recovery(service, command, context):
    await service.submit(command)
    other = context.model_copy(update={"actor_id": uuid4()})
    with pytest.raises(Denied):
        await service.lookup(other, command.operation_id)
    with pytest.raises(Denied):
        await service.recover(other, command.operation_id)
    with pytest.raises(Denied):
        await service.lookup(context, uuid4())


@pytest.mark.asyncio
async def test_producer_binding_mismatch_is_unavailable(service, journal, command, context):
    async def foreign_current(*args):
        return journal.source.model_copy(update={"subject_id": uuid4()})
    journal.current = foreign_current
    with pytest.raises(ConnectionError):
        await service.current(context, command.subject_id)
    foreign_actor = uuid4()
    paid = Operation.model_validate(DATA["success"]).model_copy(update={
        "actor_id": foreign_actor, "responsible_operator_id": foreign_actor,
    })
    async def foreign_result(*args):
        return paid
    journal.lookup = foreign_result
    journal.reconcile = foreign_result
    with pytest.raises(ConnectionError):
        await service.lookup(context, command.operation_id)
    with pytest.raises(ConnectionError):
        await service.recover(context, command.operation_id)


def test_contract_import_from_packaged_layout(tmp_path):
    import os
    import shutil
    import subprocess
    import sys
    from .conftest import ROOT
    package = tmp_path / "domains/bt_contracts/orders/releases"
    package.mkdir(parents=True)
    shutil.copyfile(ROOT / "packages/contracts-orders/releases/v1.py", package / "v1.py")
    module = tmp_path / "app/modules/releases"
    module.mkdir(parents=True)
    for name in ("__init__.py", "contracts.py", "policy.py", "service.py", "routes.py"):
        shutil.copyfile(ROOT / "services/orders/modules/releases" / name, module / name)
    env = {**os.environ, "PYTHONPATH": str(tmp_path / "domains")+os.pathsep+str(tmp_path / "app")}
    result = subprocess.run([sys.executable, "-c", "from modules.releases.routes import router_for"],
                            env=env, cwd=tmp_path, capture_output=True, timeout=10)
    assert result.returncode == 0, result.stderr.decode()


@pytest.mark.parametrize("hold", ["held", "unknown"])
@pytest.mark.asyncio
async def test_post_reservation_hold_records_pending_investigation(service, journal, command, context, hold):
    await service.submit(command)
    journal.set_source(journal.source.model_copy(update={"hold_state": hold, "hold_revision": 2}))
    result = await service.recover(context, command.operation_id)
    assert result.state == "pending" and result.next_action == "reconcile_transfer"
    assert (await service.lookup(context, command.operation_id)) == result
    assert journal.db.execute("SELECT count(*) FROM inbox").fetchone()[0] == 0
    assert journal.db.execute("SELECT count(*) FROM outbox").fetchone()[0] == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("same_movement", [False, True])
async def test_release_hold_records_its_own_investigation(database_url, monkeypatch, command, context, same_movement):
    import asyncpg
    from bt_contracts.orders.journal.v3 import Movement
    from bt_runtime.app.settings import Settings
    from bt_runtime.modules import discover
    from service_app.movement_sources import movement_binding

    modules = discover(Settings(service_name="orders", database_url=database_url).modules_path)
    adapter_type = next(module for module in modules if module.id == "L24.releases").load("journal.py:Journal")
    order = command.subject_id
    listing, unrelated = uuid4(), uuid4()
    source = Snapshot.model_validate(DATA["source"]).model_copy(update={"hold_state": "held"})
    movement = Movement(
        **movement_binding(command, uuid4(), 1, order_revision=command.expected_revision),
        kind="release", amount_minor=source.total_minor, recipient_id=source.seller_id,
        destination={"id": command.recipient_id, "owner_id": source.seller_id,
                     "revision": command.recipient_revision, "organization_id": None, "route": "card",
                     "reference": "SIM-RECIPIENT-" + str(command.recipient_id)},
        release_amounts={"gross_minor": source.total_minor, "business_fee_minor": source.business_fee_minor,
                         "buyer_fee_minor": source.buyer_fee_minor, "shipping_minor": 0, "tax_minor": 0,
                         "transfer_minor": source.principal_minor - source.business_fee_minor},
    )
    result = Operation(
        **command.model_dump(), state="pending", revision=1, missing=[], pending_reason="transfer_pending",
        next_actor="payout_operator", responsible_operator_id=context.actor_id,
        responsibility_revision=source.responsibility_revision, next_action="reconcile_transfer", next_review_at=NOW,
    )

    async with asyncpg.create_pool(database_url, min_size=1, max_size=1) as pool:
        adapter = adapter_type(pool, None)
        monkeypatch.setattr(adapter, "source", AsyncMock(return_value=source))
        async with pool.acquire() as tx, tx.transaction():
            await tx.execute(
                """INSERT INTO l08_watches(id,listing_id,seller_id,listing_revision,sale_mode)
                   VALUES($1,$2,$3,1,'fixed')""", command.watch_id, listing, source.seller_id,
            )
            await tx.execute(
                """INSERT INTO l08_orders(id,watch_id,listing_id,buyer_id,seller_id,quote_id,state,currency,total_minor)
                   VALUES($1,$2,$3,$4,$5,$6,'awaiting_payment','USD',$7)""",
                order, command.watch_id, listing, source.buyer_id, source.seller_id, command.quote_id, source.total_minor,
            )
            await tx.execute(
                """INSERT INTO l13_money_operations(id,order_id,kind,request,money,amount_minor,fee_minor,next_actor)
                   VALUES($1,$2,'release',$3,'{}',$4,$5,$6)""",
                movement.operation_id, order, movement.model_dump_json(), movement.amount_minor,
                source.business_fee_minor, context.actor_id,
            )
            await tx.execute(
                """INSERT INTO l24_release_bindings(operation_id,order_id,command,result,movement_id)
                   VALUES($1,$2,$3,$4,$5)""",
                command.operation_id, order, command.model_dump_json(), result.model_dump_json(), movement.operation_id,
            )
            investigated = movement.operation_id if same_movement else uuid4()
            if not same_movement:
                await tx.execute(
                    """INSERT INTO l13_money_operations(id,order_id,kind,request,money,amount_minor,fee_minor,next_actor)
                       VALUES($1,$2,'refund','{}','{}',1,0,$3)""", investigated, order, context.actor_id,
                )
            await tx.execute(
                """INSERT INTO l13_money_reconciliations(event_id,operation_id,order_id,next_actor)
                   VALUES($1,$2,$3,$4)""", unrelated, investigated, order, context.actor_id,
            )

        pending = await adapter.lookup(context, command.operation_id)
        assert pending.state == "pending" and pending.pending_reason == "investigation"
        assert pending.order_investigation
        assert await adapter.reconcile(context, command.operation_id) == pending
        reviews = await pool.fetch(
            """SELECT r.event_id,r.operation_id,c.event_id IS NOT NULL AS release_check
               FROM l13_money_reconciliations_active r
               LEFT JOIN l13_release_recovery_checks c ON c.event_id=r.event_id
               WHERE r.order_id=$1""", order,
        )
        assert [(r["event_id"], r["operation_id"]) for r in reviews if not r["release_check"]] == [
            (unrelated, investigated),
        ]
        assert [r["operation_id"] for r in reviews if r["release_check"]] == [movement.operation_id]


def test_verified_organization_recipient_owns_business_payout(journal):
    organization_id = uuid4()
    source = journal.source.model_copy(update={
        'organization_id': organization_id, 'recipient_owner_id': organization_id,
    })
    assert 'recipient_unverified' not in conditions(source, NOW)
    individual = source.model_copy(update={'recipient_owner_id': source.seller_id})
    assert 'recipient_unverified' in conditions(individual, NOW)


@pytest.mark.asyncio
@pytest.mark.parametrize("delegate", [False, True])
@pytest.mark.parametrize(("stale_policy", "missing_origin"), [(False, False), (True, False), (False, True)])
@pytest.mark.parametrize("receipt_watch_revision, payment_after_handoff", [(1, False), (2, False), (2, True)])
@pytest.mark.parametrize("reconciliation", [False, True])
@pytest.mark.parametrize("kind_mismatch", [False, True])
@pytest.mark.parametrize('current_watch_revision', [2, 3])
async def test_release_uses_immutable_handoff_watch_revision(
    monkeypatch, journal, context, receipt_watch_revision, reconciliation, delegate, payment_after_handoff, stale_policy,
    kind_mismatch, missing_origin, current_watch_revision,
):
    from contextlib import asynccontextmanager

    from o07_releases import journal as native

    source = journal.source.model_copy(update={"watch_revision": 2, "payment_state": "unpaid"})
    order = {
        "watch_id": source.watch_id,
        "quote_id": source.quote_id,
        "organization_id": source.organization_id,
        "total_minor": source.total_minor,
        "buyer_id": source.buyer_id,
        "seller_id": source.seller_id,
        "state": "paid_held",
        "order_kind": "sale",
        "revision": source.payment_revision,
    }
    snapshot = {
        "policy_revision": source.policy_revision,
        "price_minor": source.principal_minor,
        "buyer_fee_minor": source.buyer_fee_minor,
        "seller_commission_minor": source.business_fee_minor,
        "shipping_minor": source.shipping_minor,
        "tax_minor": source.tax_minor,
    }
    recipient = "test-delegate" if delegate else source.buyer_id
    handoff = {
        "receipt_id": "buyer-receipt", "state": "received", "revision": 3, "watch_revision": receipt_watch_revision,
        "accepted_window_hours": 120,
        "policy_revision": source.policy_revision + int(stale_policy),
        "quote_id": str(source.quote_id), "quote_revision": source.quote_revision,
        "dispute_deadline": (source.receipt.received_at + timedelta(hours=120)).isoformat(),
        "watch_id": str(source.watch_id), "to_actor": str(recipient), "held": False,
        "custodian": str(recipient), "from_actor": str(source.seller_id),
        "buyer_received_at": source.receipt.received_at.isoformat(),
        "last_receipt_at": source.receipt.received_at.isoformat(),
        "proof": {"source": "approved_proof" if delegate else "buyer_acknowledgement",
                  "signed_handoff": True, "recipient": str(recipient)},
    }
    current = handoff | {"state": "received", "revision": 4, "watch_revision": 2, "window_hours": 72}
    tx = SimpleNamespace(
        fetchrow=AsyncMock(side_effect=[
            {"quote_revision": source.quote_revision, "snapshot": snapshot,
             "seller_type": "dealer" if kind_mismatch else "private"},
            {"attempt_id": uuid4(), "posted_at": source.receipt.received_at + timedelta(seconds=int(payment_after_handoff))},
        ]),
        fetch=AsyncMock(return_value=[]),
        fetchval=AsyncMock(side_effect=[current, None if missing_origin else handoff, reconciliation, False]),
    )

    @asynccontextmanager
    async def transaction(pool):
        yield tx

    monkeypatch.setattr(native, "unit_of_work", transaction)
    monkeypatch.setattr(native, "lock_order", AsyncMock(return_value=order))
    monkeypatch.setattr(native, "lock_watch", AsyncMock(return_value={'revision': current_watch_revision}))
    provider = SimpleNamespace(current=AsyncMock(return_value=source))
    def clock():
        return source.receipt.received_at + timedelta(hours=120)

    service = Releases(native.Journal(None, provider), clock=clock)
    if kind_mismatch:
        with pytest.raises(ConnectionError, match="release_kind_changed"):
            await service.current(context, source.subject_id)
        tx.fetch.assert_not_awaited()
        return
    preview = await service.current(context, source.subject_id)
    result = preview.snapshot
    assert result.hold_state == "clear"
    assert ("payment_not_held" in preview.missing) is reconciliation
    assert ("principal_unavailable" in preview.missing) is reconciliation
    assert any("l13_money_reconciliations_active" in call.args[0] for call in tx.fetchval.await_args_list)
    receipt_query = tx.fetchval.await_args_list[1]
    assert 'JOIN l24_custody_origins USING (operation_id)' in receipt_query.args[0]
    assert receipt_query.args[1:] == (str(source.subject_id), handoff['receipt_id'])
    if receipt_watch_revision == current_watch_revision == 2 and not payment_after_handoff and not stale_policy and not missing_origin:
        assert result.receipt.recipient == recipient
        assert "receipt_required" not in preview.missing
        assert result.receipt.watch_revision == 2
        assert result.receipt.source_revision == 3
        deadline = result.receipt.dispute_deadline
        assert deadline == source.receipt.received_at + timedelta(hours=120)
        public_receipt = preview.model_dump(mode="json")["snapshot"]["receipt"]
        assert {"source_id", "source_revision"}.isdisjoint(public_receipt)
        assert public_receipt["dispute_deadline"] == deadline.isoformat().replace("+00:00", "Z")
        assert "window_open" in conditions(result, deadline - timedelta(microseconds=1))
        assert "window_open" not in conditions(result, deadline)
    else:
        assert result.receipt is None


@pytest.mark.asyncio
async def test_release_preview_follows_current_operator_assignment(monkeypatch, journal, context):
    from contextlib import asynccontextmanager

    from o07_releases import journal as native

    @asynccontextmanager
    async def transaction(pool):
        yield None

    monkeypatch.setattr(native, 'unit_of_work', transaction)
    adapter = native.Journal(None, None)
    current_source = AsyncMock(return_value=journal.source)
    monkeypatch.setattr(adapter, 'source', current_source)
    service = Releases(adapter, clock=lambda: NOW)
    order_id = journal.source.subject_id

    assert (await service.current(context, order_id)).snapshot.subject_id == order_id
    replacement = context.model_copy(update={'actor_id': uuid4()})
    current_source.return_value = journal.source.model_copy(update={
        'responsible_operator_id': replacement.actor_id, 'responsibility_revision': 2,
    })
    with pytest.raises(Denied):
        await service.current(context, order_id)
    assert (await service.current(replacement, order_id)).snapshot.subject_id == order_id


@pytest.mark.asyncio
async def test_unassigned_submitter_cannot_reserve_release(monkeypatch, journal, command):
    from contextlib import asynccontextmanager

    from o07_releases import journal as native

    tx = SimpleNamespace(execute=AsyncMock(), fetchrow=AsyncMock(return_value=None))

    @asynccontextmanager
    async def transaction(pool):
        yield tx

    monkeypatch.setattr(native, 'unit_of_work', transaction)
    monkeypatch.setattr(native, 'lock_order', AsyncMock(return_value={}))
    reserve = AsyncMock()
    monkeypatch.setattr(native, 'reserve_movement', reserve)
    provider = SimpleNamespace(movement=AsyncMock())
    adapter = native.Journal(None, provider)
    source = journal.source.model_copy(update={'responsible_operator_id': uuid4()})
    monkeypatch.setattr(adapter, 'source', AsyncMock(return_value=source))

    with pytest.raises(Denied):
        await Releases(adapter).submit(command)

    provider.movement.assert_not_awaited()
    reserve.assert_not_awaited()
    assert all('INSERT' not in call.args[0] for call in tx.fetchrow.await_args_list)


@pytest.mark.asyncio
@pytest.mark.parametrize('failure', [None, 'interrupted_dispatch', 'signing', 'settlement', 'pending_callback', 'declined'])
@pytest.mark.parametrize('surcharges', [(0, 0, 0), (15000, 1000, 2000)])
async def test_native_submit_returns_signed_completion_and_replays_it(
    monkeypatch, journal, command, context, failure, surcharges,
):
    from contextlib import asynccontextmanager

    from bt_contracts.orders.journal.v3 import Movement, MovementCallback, ReleaseAmounts
    from bt_contracts.orders.payments.signatures import verify_payload
    from o07_releases import journal as native
    from o07_releases.service import UnknownOperation

    receipt = journal.source.receipt.model_copy(update={'source_id': uuid4(), 'source_revision': 2})
    buyer_fee, shipping, tax = surcharges
    source = journal.source.model_copy(update={
        'receipt': receipt, 'buyer_fee_minor': buyer_fee, 'shipping_minor': shipping, 'tax_minor': tax,
        'total_minor': journal.source.principal_minor + sum(surcharges),
    })
    binding = None
    committed = False
    movement = {'state': 'pending', 'revision': 1}
    signed_completion = None
    order_review = False

    async def fetchrow(sql, *args):
        if 'FROM l13_dispute_release_decisions' in sql:
            assert args == (command.subject_id,)
            return None
        if 'FROM l13_movement_origins' in sql:
            assert args == (command.operation_id, movement['revision'])
            return signed_completion
        if 'FROM l13_release_recovery_' in sql:
            assert args == (command.operation_id, movement['sequence'])
            return None
        return movement if 'FROM l13_money_operations' in sql else binding

    tx = SimpleNamespace(fetchrow=fetchrow, execute=AsyncMock(), fetchval=AsyncMock(), fetch=AsyncMock(return_value=[]))

    @asynccontextmanager
    async def transaction(pool):
        nonlocal committed
        yield tx
        if binding is not None:
            committed = True

    async def settle(tx, raw, signature, request_id, **kwargs):
        nonlocal signed_completion
        assert committed and binding['movement_id'] == command.operation_id
        callback = verify_payload(raw, signature, MovementCallback)
        assert callback.request == money and callback.outcome == 'confirmed'
        if failure == 'settlement' and settle_once.await_count == 1:
            raise TimeoutError
        if failure == 'pending_callback' and settle_once.await_count == 1:
            movement.update(sequence=callback.sequence)
            return
        assert callback.sequence == movement.get('sequence', 0) + 1
        if failure == 'declined':
            movement.update(state='declined', revision=2)
            return
        movement.update(state='confirmed', revision=2)
        signed_completion = {'payload': raw, 'signature': signature}

    from service_app.movement_sources import movement_binding

    money = Movement(
        **movement_binding(command, receipt.source_id, receipt.source_revision, order_revision=19),
        kind='release', amount_minor=source.total_minor, recipient_id=source.recipient_owner_id,
        destination={'id': command.recipient_id, 'owner_id': source.recipient_owner_id, 'revision': command.recipient_revision,
                     'organization_id': source.organization_id, 'route': 'card',
                     'reference': 'SIM-RECIPIENT-' + str(command.recipient_id)},
        release_amounts=ReleaseAmounts(gross_minor=source.total_minor, business_fee_minor=source.business_fee_minor,
                                       buyer_fee_minor=buyer_fee, shipping_minor=shipping, tax_minor=tax,
                                       transfer_minor=source.principal_minor - source.business_fee_minor),
    )
    movement.update(id=money.operation_id, sequence=0, request=money.model_dump(mode='json'),
                    order_id=money.order_id, kind=money.kind)
    monkeypatch.setenv('BT_SIMULATED_PAYMENT_SECRET', 'test-local-release-signing-secret')
    monkeypatch.setattr(native, 'unit_of_work', transaction)
    monkeypatch.setattr(native, 'lock_order', AsyncMock(return_value={'revision': money.expected_revision}))
    def fetch_value(sql, *args):
        nonlocal binding
        if sql.startswith('INSERT INTO l24_release_bindings'):
            operation_id, order_id, saved, result, movement_id = args
            binding = dict(operation_id=operation_id, order_id=order_id, command=saved,
                           result=result, movement_id=movement_id)
            return operation_id
        if 'SELECT 1 FROM l13_money_reconciliations_active' in sql:
            return 1 if order_review else None
        if 'latest.sequence+1' in sql:
            return movement.get('sequence', 0) + 1 if movement['state'] == 'pending' else None
        if 'pg_try_advisory_xact_lock' in sql:
            return True
        if 'clock_timestamp' in sql:
            return NOW
        if 'SELECT request FROM' in sql:
            return money.model_dump_json()
        return None

    tx.fetchval.side_effect = fetch_value
    if failure == 'signing':
        monkeypatch.delenv('BT_SIMULATED_PAYMENT_SECRET')
    async def reserve_bound(tx, movement, reader, *, producer, require_new, bind_release_transfer):
        await bind_release_transfer(tx, movement)

    reserve = AsyncMock(side_effect=reserve_bound)
    settle_once = AsyncMock(side_effect=settle)
    monkeypatch.setattr(native, 'reserve_movement', reserve)
    monkeypatch.setattr(native, 'settle_movement', settle_once)
    provider = SimpleNamespace(movement=AsyncMock(return_value=(money, None, 'trust')), bind_transfer=AsyncMock())
    adapter = native.Journal(None, provider)
    monkeypatch.setattr(adapter, 'source', AsyncMock(return_value=source))
    service = Releases(adapter, clock=lambda: NOW)
    with pytest.raises(UnknownOperation):
        await service.lookup(context, command.operation_id)
    if failure == 'interrupted_dispatch':
        with monkeypatch.context() as interrupted:
            interrupted.setattr(adapter, 'dispatch', AsyncMock(side_effect=ConnectionError))
            interrupted_submit = await service.submit(command)
        assert interrupted_submit.pending_reason == 'response_unknown'
        retained = await service.lookup(context, command.operation_id)
        assert (retained.operation_id, retained.pending_reason) == (command.operation_id, 'transfer_pending')
        with pytest.raises(native.Denied):
            await service.submit(command.model_copy(update={'recipient_revision': command.recipient_revision + 1}))
        adapter.source.return_value = source.model_copy(update={'hold_state': 'unknown'})
        assert (await service.submit(command)).pending_reason == 'investigation'
        adapter.source.return_value = source
        settle_once.assert_not_awaited()
    submitted = await service.submit(command)
    provider.bind_transfer.assert_awaited_once_with(tx, context, money)
    assert committed
    if failure == 'declined':
        assert (submitted.state, submitted.pending_reason, submitted.revision) == ('denied', 'transfer_failed', 2)
        adapter.source.return_value = source.model_copy(update={'hold_state': 'held'})
        monkeypatch.setattr(native, 'dispute_held', AsyncMock(return_value=False))
        assert await service.lookup(context, command.operation_id) == submitted
        order_review = True
        investigated = submitted.model_copy(update={'order_investigation': True})
        assert await service.lookup(context, command.operation_id) == investigated
        assert await service.recover(context, command.operation_id) == investigated
        assert await service.submit(command) == investigated
        reserve.assert_awaited_once()
        settle_once.assert_awaited_once()
        return
    if failure in {'signing', 'settlement', 'pending_callback'}:
        assert submitted.state == 'pending'
        assert submitted == await service.lookup(context, command.operation_id)
        monkeypatch.setenv('BT_SIMULATED_PAYMENT_SECRET', 'test-local-release-signing-secret')
        recovered = await service.recover(context, command.operation_id)
        submitted = await service.lookup(context, command.operation_id)
        assert submitted == recovered
    assert submitted.state == 'paid_out'
    from base64 import b64decode

    signed = submitted.signed_completion
    retained_completion = signed_completion
    signed_completion = None
    with pytest.raises(ConnectionError, match='release_completion_unavailable'):
        await service.lookup(context, command.operation_id)
    signed_completion = retained_completion
    raw = b64decode(signed.body_base64)
    assert raw == signed_completion['payload']
    assert verify_payload(raw, signed.signature, MovementCallback).request == money
    assert submitted.gross_minor == source.total_minor
    assert submitted.fee_minor == source.business_fee_minor + sum(surcharges)
    assert submitted.gross_minor == submitted.fee_minor + submitted.net_minor
    assert submitted.net_minor == source.principal_minor - source.business_fee_minor
    assert submitted == await service.lookup(context, command.operation_id)
    assert submitted == await service.submit(command)
    assert submitted == await service.recover(context, command.operation_id)
    # An older facade receipt stored principal and business fee only.
    binding['result'] = submitted.model_copy(update={
        'gross_minor': source.principal_minor, 'fee_minor': source.business_fee_minor,
    }).model_dump_json()
    assert submitted == await service.lookup(context, command.operation_id)
    assert submitted.order_investigation is False
    order_review = True
    investigated = submitted.model_copy(update={'order_investigation': True})
    assert await service.lookup(context, command.operation_id) == investigated
    assert await service.recover(context, command.operation_id) == investigated
    assert await service.submit(command) == investigated
    reserve.assert_awaited_once()
    assert settle_once.await_count == (2 if failure in {'settlement', 'pending_callback'} else 1)
    if failure == 'settlement':
        assert settle_once.await_args_list[0].args[1:3] == settle_once.await_args_list[1].args[1:3]




@pytest.mark.asyncio
async def test_recovery_checks_current_hold_using_the_original_destination(monkeypatch, journal, command):
    from o07_releases import journal as native

    receipt = journal.source.receipt.model_copy(update={'source_id': uuid4(), 'source_revision': 2})
    source = journal.source.model_copy(update={
        'receipt': receipt, 'active_release_operation_id': command.operation_id,
    })
    destination = SimpleNamespace(id=command.recipient_id, revision=command.recipient_revision,
                                  owner_id=source.seller_id)
    movement = SimpleNamespace(operation_id=command.operation_id, destination=destination,
                               source_id=receipt.source_id, source_revision=receipt.source_revision,
                               actor_id=command.actor_id, organization_id=command.organization_id,
                               release_amounts=SimpleNamespace(transfer_minor=475000))
    tx = SimpleNamespace(fetchrow=AsyncMock(return_value={'command': command.model_dump_json()}),
                         fetchval=AsyncMock(return_value=NOW))
    adapter = native.Journal(None, SimpleNamespace(bind_transfer=AsyncMock()))
    reader = AsyncMock(return_value=source.model_copy(update={'hold_state': 'held'}))
    monkeypatch.setattr(adapter, 'source', reader)

    local_hold = AsyncMock(return_value=False)
    monkeypatch.setattr(native, 'dispute_held', local_hold)
    assert await adapter.settlement_guard(tx, movement) is True
    assert await adapter.settlement_guard(tx, movement, decline=True) is True
    local_hold.return_value = True
    assert await adapter.settlement_guard(tx, movement) is True
    assert await adapter.settlement_guard(tx, movement, decline=True) is False
    reader.return_value = source.model_copy(update={'hold_state': 'unknown'})
    assert await adapter.settlement_guard(tx, movement, decline=True) is True
    reader.return_value = source
    assert await adapter.settlement_guard(tx, movement, decline=True) is False
    assert await adapter.settlement_guard(tx, movement) is False
    assert reader.await_args.kwargs['original_transfer'] is movement
    for changed in (
        {'recipient_verified': False},
        {'recipient_id': uuid4()},
        {'recipient_revision': command.recipient_revision + 1},
        {'recipient_owner_id': uuid4()},
    ):
        reader.return_value = source.model_copy(update=changed)
        assert await adapter.settlement_guard(tx, movement) is True

    deadline = NOW + timedelta(hours=48)
    reader.return_value = source.model_copy(update={
        'receipt': receipt.model_copy(update={'dispute_deadline': deadline}),
    })
    assert await adapter.settlement_guard(tx, movement) is True
    tx.fetchval.return_value = deadline
    assert await adapter.settlement_guard(tx, movement) is False


@pytest.mark.asyncio
async def test_reassigned_operator_recovers_the_original_transfer(monkeypatch, journal, command, context):
    from contextlib import asynccontextmanager

    from o07_releases import journal as native

    new_operator = uuid4()
    replacement = context.model_copy(update={'actor_id': new_operator})
    movement = object()
    binding = {'command': command.model_dump_json(), 'movement_id': command.operation_id,
               'order_id': command.subject_id}
    tx = SimpleNamespace(fetchrow=AsyncMock(return_value=binding))

    @asynccontextmanager
    async def transaction(pool):
        yield tx

    source = journal.source.model_copy(update={'responsible_operator_id': new_operator, 'responsibility_revision': 2})
    receipt = Operation(**command.model_dump(), state='paid_out', revision=2,
                        next_actor='payout_operator', responsible_operator_id=new_operator,
                        responsibility_revision=2, next_action='complete', next_review_at=NOW,
                        gross_minor=500000, fee_minor=25000, net_minor=475000, recovered_by=new_operator)

    async def reconcile(tx, original, order, *, actor_id, release_guard, **kwargs):
        assert original is movement and actor_id == new_operator
        assert kwargs['recovery_actor'] == new_operator
        assert await release_guard(tx, original) is False

    monkeypatch.setattr(native, 'unit_of_work', transaction)
    monkeypatch.setattr(native, 'lock_order', AsyncMock(return_value={}))
    recover = AsyncMock(side_effect=reconcile)
    monkeypatch.setattr(native, 'recover_release', recover)
    adapter = native.Journal(None, None)
    monkeypatch.setattr(adapter, 'source', AsyncMock(return_value=source))
    monkeypatch.setattr(adapter, 'original_transfer', AsyncMock(return_value=movement))
    original_receipt = receipt.model_copy(update={
        'responsible_operator_id': context.actor_id, 'responsibility_revision': 1, 'recovered_by': None,
    })
    monkeypatch.setattr(adapter, 'outcome', AsyncMock(return_value=original_receipt))
    guard = AsyncMock(return_value=False)
    monkeypatch.setattr(adapter, 'settlement_guard', guard)
    service = Releases(adapter)

    with pytest.raises(Denied):
        await service.lookup(context, command.operation_id)
    with pytest.raises(Denied):
        await service.recover(context, command.operation_id)
    with pytest.raises(Denied):
        await service.lookup(replacement.model_copy(update={'actor_id': uuid4()}), command.operation_id)
    lookup_receipt = receipt.model_copy(update={'recovered_by': None})
    assert await service.lookup(replacement, command.operation_id) == lookup_receipt
    recover.assert_not_awaited()
    assert await service.recover(replacement, command.operation_id) == receipt
    assert await service.lookup(replacement, command.operation_id) == lookup_receipt
    recover.assert_awaited_once()
    assert receipt.actor_id == command.actor_id
    guard.assert_awaited_once_with(tx, movement, context=replacement)


@pytest.mark.asyncio
@pytest.mark.parametrize('kind', ['customization', 'service'])
async def test_native_release_routes_bind_operator_and_selected_organization(monkeypatch, command, journal, kind):
    from fastapi import FastAPI
    from httpx import ASGITransport, AsyncClient

    from o07_releases import native_routes
    from o07_releases.contracts import Context
    from service_app import orders_dependencies

    organization_id, buyer_id = uuid4(), uuid4()
    command = command.model_copy(update={'organization_id': organization_id})
    context = Context(actor_id=command.actor_id, organization_id=organization_id)
    source = journal.source.model_copy(update={
        'kind': kind, 'organization_id': organization_id, 'buyer_fee_minor': 0,
        'recipient_owner_id': organization_id,
        'total_minor': journal.source.principal_minor, 'dispute_window_hours': 168,
        'quality_current': True, 'quality_pass': True, 'quality_actual_tests': True,
        'quality_fit_checked': True, 'quality_returned_parts_checked': True,
        'assessor_id': uuid4(), 'approver_id': uuid4(), 'quality_reviewer_id': uuid4(),
    })
    journal.set_source(source)
    journal.now = source.receipt.received_at + timedelta(hours=168)
    facade = Releases(journal, clock=lambda: journal.now)
    release = SimpleNamespace(**{method: AsyncMock(wraps=getattr(facade, method))
                                 for method in ('current', 'submit', 'lookup', 'recover')})
    monkeypatch.setattr(native_routes, 'facade', lambda request: release)

    selected_organization = organization_id
    default_organization = None

    async def identity_request(method, path, *, headers):
        assert method == 'GET'
        base = '/internal/v1/principal'
        assert path in (base, f'{base}?organization_id={organization_id}')
        actors = {'Bearer test-payout-operator': command.actor_id, 'Bearer test-buyer': buyer_id}
        payload = {'actor': {
            'subject_id': str(actors[headers['Authorization']]),
            'organization_id': str(selected_organization) if path != base else default_organization,
            'session_id': 'test-release-session',
        }}
        return SimpleNamespace(status_code=200, json=lambda: payload)

    monkeypatch.setattr(orders_dependencies, 'clients',
                        lambda app: {'identity': SimpleNamespace(request=identity_request)})
    app = FastAPI()
    app.include_router(native_routes.router)

    @app.middleware('http')
    async def request_id(request, call_next):
        request.state.request_id = 'test-payout-request'
        return await call_next(request)

    preview = f'/v1/releases/{command.subject_id}'
    operation = f'/v1/releases/operations/{command.operation_id}'
    query = {'organization_id': str(organization_id)}
    operator = {'Authorization': 'Bearer test-payout-operator'}
    buyer = {'Authorization': 'Bearer test-buyer'}
    body = command.model_dump(mode='json')
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        assert (await client.post('/v1/releases', headers=operator, json=body)).status_code == 403
        assert (await client.post('/v1/releases', headers=buyer, params=query, json=body)).status_code == 403
        release.submit.assert_not_awaited()
        current = await client.get(preview, headers=operator, params=query)
        assert current.status_code == 200
        assert current.json()['snapshot']['kind'] == kind
        assert current.json()['missing'] == []
        submitted = await client.post('/v1/releases', headers=operator, params=query, json=body)
        assert submitted.status_code == 200 and submitted.json()['state'] == 'pending'
        retained = await client.get(operation, headers=operator, params=query)
        assert retained.status_code == 200 and retained.json() == submitted.json()
        completed = await client.post(operation + '/recover', headers=operator, params=query)
        assert completed.status_code == 200 and completed.json()['state'] == 'paid_out'
        replay = await client.post('/v1/releases', headers=operator, params=query, json=body)
        assert replay.status_code == 200 and replay.json() == completed.json()
        default_organization = str(organization_id)
        for method, path in (('GET', preview), ('POST', '/v1/releases'),
                             ('GET', operation), ('POST', operation + '/recover')):
            options = {'json': body} if path == '/v1/releases' else {}
            assert (await client.request(method, path, headers=operator, **options)).status_code == 403
        selected_organization = uuid4()
        for method, path in (('GET', preview), ('POST', '/v1/releases'),
                             ('GET', operation), ('POST', operation + '/recover')):
            options = {'json': body} if path == '/v1/releases' else {}
            response = await client.request(method, path, headers=operator, params=query, **options)
            assert response.status_code == 403

        selected_organization = organization_id
        assert (await client.get(preview, headers=buyer, params=query)).status_code == 403
        assert (await client.get(operation, headers=buyer, params=query)).status_code == 404
        assert (await client.post(operation + '/recover', headers=buyer, params=query)).status_code == 404

    buyer_context = Context(actor_id=buyer_id, organization_id=organization_id)
    assert [call.args for call in release.current.await_args_list] == [
        (context, command.subject_id), (buyer_context, command.subject_id),
    ]
    assert release.submit.await_count == 2
    release.submit.assert_awaited_with(command)
    for method in (release.lookup, release.recover):
        assert [call.args for call in method.await_args_list] == [
            (context, command.operation_id), (buyer_context, command.operation_id),
        ]


@pytest.mark.asyncio
@pytest.mark.parametrize('method', ['lookup', 'recover'])
async def test_private_release_operation_denial_matches_absence(monkeypatch, method, context):
    from fastapi import HTTPException

    from o07_releases import native_routes
    from o07_releases.service import UnknownOperation

    operation_id = uuid4()
    call = AsyncMock()
    monkeypatch.setattr(native_routes, 'facade', lambda request: SimpleNamespace(**{method: call}))
    endpoint = getattr(native_routes, method)
    responses = []
    for failure in (UnknownOperation, Denied):
        call.side_effect = failure
        with pytest.raises(HTTPException) as error:
            await endpoint(operation_id, None, context)
        responses.append((error.value.status_code, error.value.detail))
    assert responses == [(404, 'release_operation_unknown')] * 2


@pytest.mark.asyncio
async def test_release_submission_does_not_replay_another_orders_operation(monkeypatch, command, journal):
    from contextlib import asynccontextmanager

    from o07_releases import journal as native
    from o07_releases.service import UnknownOperation

    foreign_order_id = uuid4()
    foreign = command.model_copy(update={'subject_id': foreign_order_id})
    row = {'command': foreign.model_dump_json(), 'movement_id': None}

    async def scoped_row(sql, operation_id, order_id, actor_id, organization_id):
        assert "order_id=$2 AND command->>'actor_id'=$3" in sql
        assert "(command->>'organization_id') IS NOT DISTINCT FROM $4::text" in sql
        if (operation_id, order_id, actor_id, organization_id) == (
            foreign.operation_id, foreign_order_id, str(foreign.actor_id),
            str(foreign.organization_id) if foreign.organization_id is not None else None,
        ):
            return row

    tx = SimpleNamespace(execute=AsyncMock(), fetchrow=scoped_row, fetchval=AsyncMock(return_value=True))

    @asynccontextmanager
    async def transaction(pool):
        yield tx

    monkeypatch.setattr(native, 'unit_of_work', transaction)
    monkeypatch.setattr(native, 'lock_order', AsyncMock())
    provider = SimpleNamespace(movement=AsyncMock(), bind_transfer=AsyncMock())
    adapter = native.Journal(None, provider)
    monkeypatch.setattr(adapter, 'source', AsyncMock(return_value=journal.source))

    with pytest.raises(UnknownOperation):
        await adapter.reserve(command, conditions)
    tx.execute.assert_awaited_once_with(
        'SELECT pg_advisory_xact_lock(hashtextextended($1,0))', 'release:' + str(command.operation_id),
    )
    tx.fetchval.assert_awaited_once_with(
        'SELECT EXISTS (SELECT 1 FROM l24_release_bindings WHERE operation_id=$1)', command.operation_id,
    )
    provider.movement.assert_not_awaited()
    provider.bind_transfer.assert_not_awaited()
    assert row['command'] == foreign.model_dump_json()


@pytest.mark.asyncio
@pytest.mark.parametrize(('changes', 'transfer_minor', 'blocked'), [
    ({}, 475000, False),
    ({'refunded_minor': 100000, 'held_principal_minor': 400000}, 375000, False),
    ({'refund_reserved_minor': 100000, 'held_principal_minor': 400000}, 375000, True),
    ({'refunded_minor': 100000, 'held_principal_minor': 400000, 'hold_state': 'held'}, 375000, True),
    ({'hold_state': 'held'}, 475000, True),
    ({'inspection_pass': False}, 475000, True),
    ({'kind': 'dealer_watch', 'assurance_current': False}, 475000, True),
    ({'responsible_operator_id': uuid4()}, 475000, True),
    ({'quote_revision': 3}, 475000, True),
    ({'inspection_pass': False, 'receipt': None}, 0, False),
    ({'hold_state': 'held'}, 0, True),
])
async def test_direct_journal_settlement_checks_current_release_authority(
    monkeypatch, journal, command, context, changes, transfer_minor, blocked,
):
    from o07_releases import journal as native

    source = journal.source.model_copy(update=changes)
    movement = SimpleNamespace(
        operation_id=command.operation_id, order_id=command.subject_id, watch_id=command.watch_id,
        actor_id=command.actor_id, organization_id=command.organization_id, quote_id=command.quote_id,
        quote_revision=command.quote_revision,
        destination=SimpleNamespace(id=command.recipient_id, revision=command.recipient_revision,
                                    owner_id=source.seller_id),
        release_amounts=SimpleNamespace(transfer_minor=transfer_minor),
    )
    tx = SimpleNamespace(fetchrow=AsyncMock(return_value=None), fetchval=AsyncMock(return_value=NOW))
    adapter = native.Journal(None, SimpleNamespace(bind_transfer=AsyncMock()))
    reader = AsyncMock(return_value=source)
    monkeypatch.setattr(adapter, 'source', reader)

    assert await adapter.settlement_guard(tx, movement) is blocked
    reader.assert_awaited_once_with(tx, context, movement.order_id, original_transfer=movement)


@pytest.mark.asyncio
@pytest.mark.parametrize(('changes', 'transfer_minor', 'allowed'), [
    ({}, 475000, True),
    ({'refunded_minor': 100000, 'held_principal_minor': 400000}, 375000, True),
    ({'refund_reserved_minor': 100000, 'held_principal_minor': 400000}, 375000, False),
    ({'refunded_minor': 100000, 'held_principal_minor': 400000, 'hold_state': 'held'}, 375000, False),
    ({'hold_state': 'held'}, 475000, False),
    ({'responsible_operator_id': uuid4()}, 475000, False),
    ({'recipient_revision': 99}, 475000, False),
    ({'inspection_pass': False}, 475000, False),
    ({'inspection_pass': False, 'receipt': None}, 0, True),
    ({'hold_state': 'held'}, 0, False),
])
async def test_direct_reservation_checks_current_release_sources(
    monkeypatch, journal, command, context, changes, transfer_minor, allowed,
):
    from o07_releases import journal as native

    receipt = journal.source.receipt.model_copy(update={'source_id': uuid4(), 'source_revision': 2})
    source = journal.source.model_copy(update={'receipt': receipt} | changes)
    movement = SimpleNamespace(
        order_id=command.subject_id, watch_id=command.watch_id, quote_id=command.quote_id,
        quote_revision=command.quote_revision, actor_id=command.actor_id,
        organization_id=command.organization_id, source_id=receipt.source_id,
        source_revision=receipt.source_revision,
        destination=SimpleNamespace(id=command.recipient_id, revision=command.recipient_revision,
                                    owner_id=source.seller_id),
        release_amounts=SimpleNamespace(transfer_minor=transfer_minor),
    )
    tx = SimpleNamespace(fetchval=AsyncMock(return_value=NOW))
    adapter = native.Journal(None, None)
    reader = AsyncMock(return_value=source)
    monkeypatch.setattr(adapter, 'source', reader)

    assert await adapter.reservation_guard(tx, movement) is allowed
    reader.assert_awaited_once_with(tx, context, movement.order_id)


@pytest.mark.asyncio
@pytest.mark.parametrize('method', ['bank', 'whish', 'omt'])
async def test_current_replacement_recipient_and_original_recovery(monkeypatch, method):
    from bt_contracts.orders.journal.v3 import SavedSimulatedRecipient, VerifiedPayoutRecipient
    from service_app import current_sources

    source = Snapshot.model_validate(DATA['source'])
    context = current_sources.Context(actor_id=source.responsible_operator_id, organization_id=source.organization_id)
    order = dict(order_kind='sale', seller_id=source.seller_id, organization_id=source.organization_id)
    monkeypatch.setattr(current_sources, 'lock_order', AsyncMock(return_value=order))
    original = SavedSimulatedRecipient(
        id=source.recipient_id, revision=source.recipient_revision, owner_id=source.recipient_owner_id,
        organization_id=source.organization_id, route='card', reference='SIM-RECIPIENT-' + str(source.recipient_id),
    )
    replacement = VerifiedPayoutRecipient(
        id=uuid4(), revision=original.revision + 1, owner_id=original.owner_id,
        organization_id=original.organization_id, route=method, reference='synthetic_replacement',
    )
    ports = SimpleNamespace(implementation=object(), read=AsyncMock(return_value=source))
    recipients = SimpleNamespace(read=AsyncMock(return_value=replacement))
    provider = current_sources.ReleaseSources(ports, recipients)
    current = await provider.current(None, context, source.subject_id)
    assert current.recipient_verified
    assert (current.recipient_id, current.recipient_revision) == (replacement.id, replacement.revision)
    recipients.read.assert_awaited_with(
        'payout_recipient_current', VerifiedPayoutRecipient | None, None, context,
        source.subject_id, original.owner_id,
        binding={'context': context, 'order_id': source.subject_id, 'subject_id': original.owner_id},
    )

    command = SimpleNamespace(actor_id=context.actor_id, organization_id=context.organization_id,
                              subject_id=source.subject_id, recipient_id=original.id,
                              recipient_revision=original.revision)
    with pytest.raises(PermissionError):
        await provider.recipient(None, command, current)
    command.recipient_id, command.recipient_revision = replacement.id, replacement.revision
    retained = await provider.recipient(None, command, current)
    assert retained.model_dump() == replacement.model_dump()
    movement = SimpleNamespace(actor_id=context.actor_id, organization_id=context.organization_id,
                               order_id=source.subject_id, destination=retained)
    assert await provider.matches_recipient(None, movement)
    recipients.read.return_value = replacement.model_copy(update={'reference': 'synthetic_different'})
    assert not await provider.matches_recipient(None, movement)

    movement = SimpleNamespace(destination=original)
    for changes, verified in (
        ({}, True),
        ({'recipient_verified': False}, False),
        ({'recipient_id': replacement.id}, False),
        ({'recipient_revision': replacement.revision}, False),
        ({'recipient_owner_id': uuid4()}, False),
    ):
        ports.read.reset_mock()
        ports.read.return_value = source.model_copy(update={'hold_state': 'held', **changes})
        recovered = await provider.recovery(None, context, source.subject_id, movement)
        assert recovered == ports.read.return_value.model_copy(update={'recipient_verified': verified})
        assert movement.destination is original
        ports.read.assert_awaited_once_with(
            'release_recovery', Snapshot, None, context, source.subject_id, movement,
            destination=None, binding={'context': context, 'order_id': source.subject_id, 'movement': movement},
        )


@pytest.mark.asyncio
@pytest.mark.parametrize('case', ['absent', 'wrong_owner', 'wrong_organization', 'wrong_actor'])
async def test_new_release_requires_scoped_verified_recipient(monkeypatch, case):
    from bt_contracts.orders.journal.v3 import VerifiedPayoutRecipient
    from service_app import current_sources

    source = Snapshot.model_validate(DATA['source'])
    actor = uuid4() if case == 'wrong_actor' else source.responsible_operator_id
    context = current_sources.Context(actor_id=actor, organization_id=source.organization_id)
    monkeypatch.setattr(current_sources, 'lock_order', AsyncMock(return_value=dict(
        order_kind='sale', seller_id=source.seller_id, organization_id=source.organization_id,
    )))
    recipient = VerifiedPayoutRecipient(
        id=uuid4(), revision=2, owner_id=uuid4() if case == 'wrong_owner' else source.recipient_owner_id,
        organization_id=uuid4() if case == 'wrong_organization' else source.organization_id,
        route='bank', reference='synthetic_replacement',
    )
    ports = SimpleNamespace(implementation=object(), read=AsyncMock(
        side_effect=[source, None if case == 'absent' else recipient],
    ))
    provider = current_sources.ReleaseSources(ports, ports)
    if case in {'wrong_owner', 'wrong_organization'}:
        with pytest.raises(PermissionError):
            await provider.current(None, context, source.subject_id)
    else:
        assert not (await provider.current(None, context, source.subject_id)).recipient_verified
        assert ports.read.await_count == (1 if case == 'wrong_actor' else 2)


@pytest.mark.asyncio
async def test_private_boundary_binds_the_original_transfer_once():
    from bt_contracts.orders.journal.v3 import PayoutTransferBinding, SavedSimulatedRecipient
    from service_app.current_sources import ReleaseSources, SourcePorts

    actor_id, organization_id, order_id, transfer_id, recipient_id = (uuid4() for _ in range(5))
    context = Context(actor_id=actor_id, organization_id=organization_id)
    original = SavedSimulatedRecipient(
        id=recipient_id, owner_id=organization_id, organization_id=organization_id,
        revision=1, route='bank', reference='synthetic_test_original',
    )
    movement = SimpleNamespace(operation_id=transfer_id, order_id=order_id, destination=original)
    tx = object()
    bindings = {}

    async def bind_transfer(transaction, scope, subject, transfer):
        assert (transaction, scope, subject) == (tx, context, order_id)
        assert isinstance(transfer, PayoutTransferBinding)
        return bindings.setdefault(transfer.transfer_id, transfer).model_dump()

    recipients = SourcePorts('payout-recipients')
    recipients.implementation = SimpleNamespace(bind_transfer=AsyncMock(side_effect=bind_transfer))
    provider = ReleaseSources(None, recipients)

    await provider.bind_transfer(tx, context, movement)
    replacement = original.model_copy(update={'revision': 2, 'reference': 'synthetic_test_replacement'})
    with pytest.raises(PermissionError, match='payout_transfer_binding_mismatch'):
        await provider.bind_transfer(tx, context, SimpleNamespace(**(vars(movement) | {'destination': replacement})))
    await provider.bind_transfer(tx, context, movement)

    assert len(bindings) == 1
    assert bindings[transfer_id].recipient.model_dump() == original.model_dump()
    assert recipients.implementation.bind_transfer.await_count == 3

    recipients.implementation = None
    with pytest.raises(ConnectionError, match='payout-recipients_source_unavailable'):
        await provider.bind_transfer(tx, context, movement)
