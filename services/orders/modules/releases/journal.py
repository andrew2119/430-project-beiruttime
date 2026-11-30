"""The release journal inside Orders: the order, the buyer's receipt and the Orders money journal.

One release per sale, in demo money, carried out by the order's assigned money operator.
A fact that cannot be read from a current record counts against the release.
"""

import json
from contextvars import ContextVar
from datetime import timedelta
from uuid import NAMESPACE_URL, uuid4, uuid5

from bt_contracts.orders.journal.v3 import (
    CurrentAuthority, Movement, MovementCallback, ReleaseAmounts, SavedSimulatedRecipient)
from bt_contracts.orders.payments.signatures import sign
from bt_contracts_core.errors import PublicError
from bt_runtime.app.db import unit_of_work
from service_app.orders_kernel import audit, decoded, lock_order
from service_app.retained_money import retained_money

from .contracts import Operation, Receipt, Snapshot
from .service import Denied

CURRENT_REQUEST = ContextVar("release_request")
FEE_COLLECTIONS = ("failed_authentication", "job_fee")
DEFAULT_WINDOW_HOURS = 168


def module(request, module_id, target):
    found = next((item for item in request.app.state.modules if item.id == module_id), None)
    if found is None:
        raise ConnectionError("release_dependency_missing")
    return found.load(target)


async def business_answer(request, organization_id):
    """Identity's answer about the selling business, asked before the order lock."""
    if organization_id is None:
        return None, None
    ask = module(request, "L24.custody", "handover_routes.py:business_answer")
    return await ask(request, organization_id)


async def assigned_order(tx, context, order_id):
    """The locked order, only while this person is still its assigned money operator."""
    order = await lock_order(tx, order_id)
    operator = await tx.fetchval(
        "SELECT operator_id FROM l13_payment_recovery_assignments WHERE order_id=$1 FOR SHARE", order_id)
    if operator != context.actor_id or order["organization_id"] != context.organization_id:
        raise Denied()
    return order


class Facts:
    """One read of the locked order: the policy snapshot and what the money movement needs."""

    def __init__(self, snapshot, money, custody, collected, method):
        self.snapshot, self.money, self.custody = snapshot, money, custody
        self.collected, self.method = collected, method


async def read(request, tx, order, operator_id, answer):
    order_id, organization = order["id"], order["organization_id"]
    if order["order_kind"] != "sale":
        raise Denied()
    quote = await tx.fetchrow("SELECT * FROM l13_order_quotes WHERE order_id=$1", order_id)
    if quote is None or order["quote_id"] is None:
        raise PublicError("retained_quote_required", "The accepted price record is missing.", status=409)
    retained = decoded(quote["snapshot"])
    money = retained_money(retained, "sale")
    total = money["payable_minor"]
    principal = total - money["buyer_fee_minor"]

    moves = await tx.fetch("SELECT * FROM l13_money_operations WHERE order_id=$1 AND state<>'declined'", order_id)
    collected = any(row["kind"] in FEE_COLLECTIONS and row["state"] == "confirmed" for row in moves)
    fee_pending = any(row["kind"] in FEE_COLLECTIONS and row["state"] == "pending" for row in moves)
    refunds = [row for row in moves if row["kind"] == "refund"]
    refunded = min(principal, sum(row["amount_minor"] for row in refunds if row["state"] == "confirmed"))
    reserved = min(principal - refunded, sum(row["amount_minor"] for row in refunds if row["state"] != "confirmed"))
    released = next((row for row in moves if row["kind"] == "release"), None)

    paid = await tx.fetchrow(
        """SELECT a.id,a.sequence FROM l13_journal_groups g JOIN l13_payment_attempts a ON a.id=g.attempt_id
        WHERE g.order_id=$1 AND a.state='confirmed'""", order_id)
    if order["state"] == "paid_held" and paid is not None:
        payment_state = "paid_held"
    else:
        payment_state = "pending" if order["state"] in ("payment_unknown", "expired_fenced") else "unpaid"
    held = principal - refunded - reserved if payment_state == "paid_held" and released is None else 0

    custody = await module(request, "L24.custody", "received.py:custody_current")(tx, order_id)
    watch_revision = await tx.fetchval("SELECT revision FROM l08_watches WHERE id=$1", order["watch_id"])
    receipt = None
    if custody is not None and custody["buyer_receipt_id"] is not None:
        signed = await tx.fetchrow(
            "SELECT * FROM l24_handovers WHERE id=$1 AND order_id=$2", custody["buyer_receipt_id"], order_id)
        if signed is not None:
            receipt = Receipt(
                order_id=order_id, watch_id=custody["watch_id"], watch_revision=signed["watch_revision"],
                authorized_recipient=order["buyer_id"], recipient=signed["to_id"], kind="buyer_acknowledgement",
                approved=custody["state"] == "received", received_at=custody["buyer_received_at"])

    disputed = await module(request, "L13.disputes", "holds.py:dispute_hold_open")(tx, order_id)
    stopped = await tx.fetchval(
        """SELECT 1 FROM l13_cancellations WHERE order_id=$1 AND state<>'declined'
        UNION ALL SELECT 1 FROM l19_returns WHERE order_id=$1 AND state<>'declined'
        UNION ALL SELECT 1 FROM l13_money_reconciliations WHERE order_id=$1""", order_id)
    on_hold = bool(disputed or stopped or fee_pending or (custody is not None and custody["state"] == "held"))

    business, refusal = answer
    kind, assured = "private_watch", False
    if organization is not None:
        recorded = await module(request, "L24.custody", "received.py:business_assurance")(tx, order_id)
        route = custody["route"] if custody is not None else None
        named = route if route in ("dealer", "brand") else (business or {}).get("kind", "dealer")
        kind = named + "_watch"
        # Confirmed now and recorded with the order, as the same kind of business.
        assured = bool(business and recorded and recorded["organization_id"] == organization
                       and recorded["business_kind"] == business["kind"] == named)

    owner = organization or order["seller_id"]
    scope = f"-:{organization}" if organization else f"{owner}:-"
    saved = await tx.fetchrow(
        "SELECT revision,body FROM l13_payout_recipient_versions WHERE scope=$1 ORDER BY revision DESC LIMIT 1", scope)
    method = decoded(saved["body"]).get("method") if saved else None

    snapshot = Snapshot(
        subject_id=order_id, watch_id=order["watch_id"], watch_revision=watch_revision, revision=order["revision"],
        seller_id=order["seller_id"], buyer_id=order["buyer_id"], organization_id=organization, kind=kind,
        quote_id=order["quote_id"], quote_revision=quote["quote_revision"],
        policy_revision=retained["policy_revision"] if type(retained.get("policy_revision")) is int else 1,
        currency="USD", principal_minor=principal, buyer_fee_minor=money["buyer_fee_minor"],
        business_fee_minor=0 if collected else money["seller_commission_minor"], total_minor=total,
        accepted_economics=True, accepted_fee_line=True, payment_state=payment_state,
        payment_operation_id=paid["id"] if paid else None,
        payment_revision=paid["sequence"] + 1 if paid else None,
        held_principal_minor=held, refund_reserved_minor=reserved, refunded_minor=refunded,
        recipient_id=uuid5(NAMESPACE_URL, "bt:payout-recipient:" + scope),
        recipient_revision=saved["revision"] if saved else 1, recipient_owner_id=owner,
        # A payout goes to a wallet the owner saved with a sign-in code.
        recipient_verified=method in ("whish", "omt"),
        dispute_window_hours=(custody["window_hours"] if custody is not None else None) or DEFAULT_WINDOW_HOURS,
        receipt=receipt,
        # No expert inspection record is read here, so a private sale stays blocked on it.
        inspection_current=False, inspection_pass=False, inspection_independent=False,
        inspection_actual_custody=False, assurance_current=assured, quality_current=False, quality_pass=False,
        quality_actual_tests=False, quality_fit_checked=False, quality_returned_parts_checked=False,
        assessor_id=None, approver_id=None, quality_reviewer_id=None,
        hold_state="held" if on_hold else "clear", hold_revision=order["revision"],
        sources_current=not (refusal is not None and refusal.code == "assurance_unavailable"),
        active_release_operation_id=released["id"] if released else None,
        responsible_operator_id=operator_id, responsibility_revision=1)
    return Facts(snapshot, money, custody, collected, method)


async def pay_out(request, tx, order, facts, command, now):
    """Reserve the release under the order lock and record its demo result in the same transaction."""
    source, money = facts.snapshot, facts.money
    operator, organization = command.actor_id, order["organization_id"]
    amount = money["payable_minor"]
    fee, buyer_fee = source.business_fee_minor, source.buyer_fee_minor
    shipping, tax = money["shipping_minor"], money["tax_minor"]
    movement = Movement(
        operation_id=command.operation_id, order_id=order["id"], watch_id=order["watch_id"], actor_id=operator,
        organization_id=organization, expected_revision=order["revision"], quote_id=order["quote_id"],
        quote_revision=source.quote_revision, source_id=facts.custody["buyer_receipt_id"],
        source_revision=facts.custody["revision"], kind="release", amount_minor=amount,
        recipient_id=source.recipient_owner_id,
        destination=SavedSimulatedRecipient(
            id=source.recipient_id, owner_id=source.recipient_owner_id, organization_id=organization,
            revision=source.recipient_revision, route=facts.method,
            reference="SIM-RECIPIENT-" + str(source.recipient_id)),
        release_amounts=ReleaseAmounts(
            gross_minor=amount, business_fee_minor=fee, buyer_fee_minor=buyer_fee, shipping_minor=shipping,
            tax_minor=tax, transfer_minor=amount - fee - buyer_fee - shipping - tax))

    async def authority(connection, asked, producer):
        return CurrentAuthority(
            request=movement, money=money, valid_until=now + timedelta(seconds=60),
            permitted=asked == movement, responsible_actor_id=operator, permitted_refund_minor=0, hold=False,
            release_ready=True, received_at=facts.custody["buyer_received_at"],
            window_ends_at=facts.custody["closes_at"], fee_already_collected=facts.collected)

    reserve = module(request, "L13.journal", "movements.py:reserve")
    settle = module(request, "L13.journal", "movements.py:settle")
    request_id = request.state.request_id
    # Sale money moves in the journal's sale producer role.
    await reserve(tx, movement, authority, request_id, producer="trust")
    raw = MovementCallback(
        event_id=uuid4(), request=movement, outcome="confirmed", sequence=1).model_dump_json().encode()
    await settle(tx, raw, sign(raw), request_id)
    return movement


def stored(row):
    return Operation.model_validate_json(json.dumps(decoded(row["result"])))


class LiveJournal:
    async def current(self, context, order_id):
        request = CURRENT_REQUEST.get()
        answer = await business_answer(request, context.organization_id)
        async with unit_of_work(request.app.state.pool) as tx:
            order = await assigned_order(tx, context, order_id)
            return (await read(request, tx, order, context.actor_id, answer)).snapshot

    async def reserve(self, command, decide):
        request = CURRENT_REQUEST.get()
        answer = await business_answer(request, command.organization_id)
        async with unit_of_work(request.app.state.pool) as tx:
            order = await assigned_order(tx, command, command.subject_id)
            wanted = command.model_dump(mode="json")
            prior = await tx.fetchrow(
                "SELECT command,result FROM l24_release_bindings WHERE operation_id=$1", command.operation_id)
            if prior is not None:
                if decoded(prior["command"]) != wanted:
                    raise Denied()
                return stored(prior)
            facts = await read(request, tx, order, command.actor_id, answer)
            now = await tx.fetchval("SELECT clock_timestamp()")
            missing = decide(facts.snapshot, now, command)
            shared = dict(
                command.model_dump(), responsible_operator_id=command.actor_id, responsibility_revision=1)
            if missing:
                result = Operation(
                    **shared, state="denied", revision=order["revision"], missing=missing, next_actor="operator",
                    next_action="review_conditions", next_review_at=now + timedelta(hours=24))
                movement_id = None
            else:
                movement = await pay_out(request, tx, order, facts, command, now)
                revision = order["revision"] + 1
                await tx.execute("UPDATE l08_orders SET revision=$2 WHERE id=$1", order["id"], revision)
                await audit(tx, order["id"], f"user:{command.actor_id}", "release-carried-out",
                            "Demo payout recorded for the seller", revision)
                amounts = movement.release_amounts
                result = Operation(
                    **shared, state="paid_out", revision=revision, next_actor="payout_operator",
                    next_action="complete", next_review_at=now, gross_minor=amounts.gross_minor,
                    fee_minor=amounts.gross_minor - amounts.transfer_minor, net_minor=amounts.transfer_minor)
                movement_id = movement.operation_id
            await tx.execute(
                """INSERT INTO l24_release_bindings(operation_id,order_id,command,result,movement_id)
                VALUES($1,$2,$3::jsonb,$4::jsonb,$5)""",
                command.operation_id, order["id"], json.dumps(wanted), result.model_dump_json(), movement_id)
            return result

    async def lookup(self, context, operation_id):
        request = CURRENT_REQUEST.get()
        async with unit_of_work(request.app.state.pool) as tx:
            row = await tx.fetchrow(
                "SELECT order_id,result FROM l24_release_bindings WHERE operation_id=$1", operation_id)
            if row is None:
                raise Denied()
            await assigned_order(tx, context, row["order_id"])
            result = stored(row)
            if result.actor_id != context.actor_id:
                raise Denied()
            return result

    async def reconcile(self, context, operation_id):
        # A release is recorded with its result in one transaction, so recovery only reads it.
        return await self.lookup(context, operation_id)
