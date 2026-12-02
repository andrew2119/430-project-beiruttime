"""A shop sale's demo payout: only its assigned money operator releases it, once, after the buyer's window."""

import importlib.util
import json
from pathlib import Path
from uuid import UUID, uuid4

import httpx
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

# The paid, handed-over shop order comes from the custody tests, which own that setup.
_spec = importlib.util.spec_from_file_location(
    "release_handover_setup",
    Path(__file__).resolve().parents[2] / "custody/tests/test_handover_record.py",
)
_custody = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_custody)
shop = _custody.shop
run, prepare, body, keyed, hand_over = (
    _custody.run, _custody.prepare, _custody.body, _custody.keyed, _custody.hand_over)
SECRET = "test-only-simulated-payment-signing-value"


async def keep_money(database_url, order_id):
    """The accepted price lines of the paid demo order: price, buyer fee and delivery."""
    await run(
        database_url,
        "INSERT INTO l13_order_quotes(order_id,quote_id,quote_revision,listing_revision,seller_type,snapshot)"
        " SELECT id,quote_id,1,1,'dealer',$2::jsonb FROM l08_orders WHERE id=$1",
        UUID(order_id),
        '{"currency":"USD","price_minor":120000,"buyer_fee_minor":3600,"seller_commission_minor":6000,'
        '"seller_net_minor":114000,"shipping_minor":1400,"tax_minor":0,"payable_minor":125000}',
    )


async def received(shop, database_url, monkeypatch, account=True):
    """A paid shop sale the buyer has received, with an operator assigned to its money."""
    monkeypatch.setenv("BT_SIMULATED_PAYMENT_SECRET", SECRET)
    client, person, order_id, buyer, staff, selected, _ = await prepare(shop, database_url, monkeypatch)
    await keep_money(database_url, order_id)
    at = await hand_over(client, database_url, order_id, staff, selected)
    receipt = await client.post(f"/v1/order-handovers/{order_id}/buyer-receipts", headers=keyed(buyer),
                                json=await body(database_url, order_id, matches="yes", occurred_at=at.isoformat()))
    assert receipt.status_code == 200, receipt.text
    operator_id, operator = person(roles=["buyer", "operator"])
    await assign(database_url, order_id, operator_id)
    if account:
        # The business's own payout account, saved by its owner with a sign-in code.
        await run(database_url,
                  "INSERT INTO l13_payout_recipient_versions (scope, revision, body) VALUES ($1, 1, $2)",
                  "-:" + selected["organization_id"],
                  json.dumps({"method": "whish", "reference": "synthetic_shop", "synthetic": True}))
    return client, person, order_id, buyer, staff, selected, operator_id, operator


async def assign(database_url, order_id, operator_id):
    await run(database_url, "UPDATE l13_payment_recovery_assignments SET operator_id=$2 WHERE order_id=$1",
              UUID(order_id), UUID(operator_id))


async def window_closed(database_url, order_id):
    """Seven days and an hour since the buyer's receipt."""
    await run(database_url,
              "UPDATE l24_custody SET buyer_received_at=clock_timestamp()-interval '169 hours',"
              "closes_at=clock_timestamp()-interval '1 hour' WHERE order_id=$1", UUID(order_id))


def command(preview, operator_id, **more):
    """The release the operator asks for, bound to what the preview showed."""
    source = preview["snapshot"]
    names = ("organization_id", "subject_id", "watch_id", "quote_id", "quote_revision", "policy_revision",
             "recipient_id", "recipient_revision")
    return {"schema_version": "orders.releases.v1", "operation_id": str(uuid4()), "actor_id": operator_id,
            "expected_revision": source["revision"], **{name: source[name] for name in names}, **more}


async def releases(database_url, order_id):
    return [(row["kind"], row["state"]) for row in await run(
        database_url, "SELECT kind,state FROM l13_money_operations WHERE order_id=$1 AND kind='release'",
        UUID(order_id))]


async def revision_of(database_url, order_id):
    return (await run(database_url, "SELECT revision FROM l08_orders WHERE id=$1", UUID(order_id)))[0]["revision"]


def with_business_selected(client, monkeypatch, token, organization):
    """Identity answers this person with a business selected, as it does for a business member."""
    identity = client._transport.app.state.allocation_clients["identity"]
    original = identity.request

    async def request(method, path, **options):
        if path == "/internal/v1/principal" and options.get("headers", {}).get("Authorization") == "Bearer " + token:
            return httpx.Response(200, json={
                "actor": {"subject_id": token, "session_id": "test", "organization_id": organization},
                "roles": ["buyer", "operator"], "permissions": [], "organizations": [organization],
                "organization_grants": [{"organization_id": organization, "roles": ["dealer"], "permissions": []}]})
        return await original(method, path, **options)

    monkeypatch.setattr(identity, "request", request)


@pytest.mark.asyncio
async def test_only_the_assigned_money_operator_may_use_the_release_routes(shop, database_url, monkeypatch):
    client, person, order_id, buyer, staff, selected, operator_id, operator = await received(
        shop, database_url, monkeypatch)
    path = f"/v1/releases/{order_id}"
    seen = await client.get(path, headers=operator)
    assert seen.status_code == 200, seen.text
    assert seen.json()["snapshot"]["organization_id"] == selected["organization_id"]
    assert (await client.get(path, params=selected, headers=operator)).status_code == 200
    assert (await client.get(path)).status_code == 401
    # Neither the buyer, the shop's staff nor an operator who is not assigned to this order.
    _, stranger = person(roles=["buyer", "operator"])
    for headers in (buyer, staff, stranger):
        assert (await client.get(path, headers=headers)).status_code == 403
    # The order's own business only, when one is named.
    other = {"organization_id": str(uuid4())}
    assert (await client.get(path, params=other, headers=operator)).status_code == 403
    # An operator working with a business selected is acting for that business, not as the operator.
    chosen_id, chosen = person(roles=["buyer", "operator"])
    await assign(database_url, order_id, chosen_id)
    with_business_selected(client, monkeypatch, chosen_id, str(uuid4()))
    assert (await client.get(path, headers=chosen)).status_code == 403
    # A member of the selling business never releases its sale, even assigned and acting personally.
    member_id, member = person(["business.records.read"], UUID(selected["organization_id"]), ["buyer", "operator"])
    await assign(database_url, order_id, member_id)
    assert (await client.get(path, headers=member)).status_code == 403
    attempt = command(seen.json(), member_id)
    refused = await client.post("/v1/releases", json=attempt, headers=member)
    assert refused.status_code == 403, refused.text
    # The command must be the caller's own and for the order's business.
    await assign(database_url, order_id, operator_id)
    for wrong in ({"actor_id": stranger["Authorization"].removeprefix("Bearer ")},
                  {"organization_id": str(uuid4())}):
        refused = await client.post("/v1/releases", json=command(seen.json(), operator_id, **wrong), headers=operator)
        assert refused.status_code == 403, wrong
    lookup = await client.get(f"/v1/releases/operations/{attempt['operation_id']}", headers=operator)
    assert lookup.status_code == 403
    assert await run(database_url, "SELECT 1 FROM l24_release_bindings WHERE order_id=$1", UUID(order_id)) == []
    assert await releases(database_url, order_id) == []


@pytest.mark.asyncio
async def test_a_release_before_the_window_closes_is_kept_as_denied(shop, database_url, monkeypatch):
    client, _, order_id, _, _, _, operator_id, operator = await received(
        shop, database_url, monkeypatch, account=False)
    preview = (await client.get(f"/v1/releases/{order_id}", headers=operator)).json()
    assert {"recipient_unverified", "window_open"} <= set(preview["missing"]), preview
    assert "receipt_required" not in preview["missing"] and "assurance_required" not in preview["missing"]
    revision = await revision_of(database_url, order_id)
    asked = command(preview, operator_id)
    first = await client.post("/v1/releases", json=asked, headers=operator)
    assert first.status_code == 200, first.text
    assert first.json()["state"] == "denied" and {"recipient_unverified", "window_open"} <= set(first.json()["missing"])
    # The refusal is kept under its operation: a replay returns it, a different command under it is refused.
    again = await client.post("/v1/releases", json=asked, headers=operator)
    assert again.status_code == 200 and again.json() == first.json()
    looked = await client.get(f"/v1/releases/operations/{asked['operation_id']}", headers=operator)
    assert looked.status_code == 200 and looked.json() == first.json()
    changed = await client.post("/v1/releases", json={**asked, "policy_revision": asked["policy_revision"] + 1},
                                headers=operator)
    assert changed.status_code == 403, changed.text
    assert await releases(database_url, order_id) == []
    assert await revision_of(database_url, order_id) == revision


@pytest.mark.asyncio
async def test_a_received_shop_sale_releases_once_to_the_business_account(shop, database_url, monkeypatch):
    client, _, order_id, _, _, selected, operator_id, operator = await received(shop, database_url, monkeypatch)
    await window_closed(database_url, order_id)
    preview = await client.get(f"/v1/releases/{order_id}", headers=operator)
    assert preview.status_code == 200 and preview.json()["missing"] == [], preview.text
    source = preview.json()["snapshot"]
    assert (source["kind"], source["recipient_owner_id"]) == ("dealer_watch", selected["organization_id"])
    revision = await revision_of(database_url, order_id)
    asked = command(preview.json(), operator_id)
    done = await client.post("/v1/releases", json=asked, headers=operator)
    assert done.status_code == 200, done.text
    result = done.json()
    assert (result["state"], result["missing"], result["revision"]) == ("paid_out", [], revision + 1), result
    assert result["gross_minor"] == 125000 and result["fee_minor"] + result["net_minor"] == 125000
    assert result["net_minor"] == 114000
    assert await releases(database_url, order_id) == [("release", "confirmed")]
    assert await revision_of(database_url, order_id) == revision + 1
    audited = await run(database_url, "SELECT actor_key FROM l08_audit WHERE resource_id=$1 AND action=$2",
                        UUID(order_id), "release-carried-out")
    assert [row["actor_key"] for row in audited] == [f"user:{operator_id}"]
    # The same release again returns its result; the recorded one also answers a lookup and a recovery.
    again = await client.post("/v1/releases", json=asked, headers=operator)
    assert again.status_code == 200 and again.json() == result
    for answer in (await client.get(f"/v1/releases/operations/{asked['operation_id']}", headers=operator),
                   await client.post(f"/v1/releases/operations/{asked['operation_id']}/recover", headers=operator)):
        assert answer.status_code == 200 and answer.json() == result, answer.text
    changed = await client.post("/v1/releases", json={**asked, "expected_revision": revision + 1}, headers=operator)
    assert changed.status_code == 403
    # A new release for the same sale finds the money already released.
    later = (await client.get(f"/v1/releases/{order_id}", headers=operator)).json()
    assert "release_exists" in later["missing"]
    second = await client.post("/v1/releases", json=command(later, operator_id), headers=operator)
    assert second.status_code == 200 and second.json()["state"] == "denied", second.text
    assert "release_exists" in second.json()["missing"]
    assert await releases(database_url, order_id) == [("release", "confirmed")]


async def owner_saves_the_account(client, person, selected, monkeypatch):
    """The business owner saves its payout account through the payout account route, with a spent sign-in code."""
    signing = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    monkeypatch.setenv("BT_SERVICE_AUTH_PRIVATE_KEY", signing.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode())
    identity = client._transport.app.state.allocation_clients["identity"]
    original = identity.request
    spent = []

    async def request(method, path, **options):
        if path == "/internal/v1/two-factor/consume":
            spent.append(options["json"])
            return httpx.Response(200, json={"schema_version": 1, "state": "consumed", "revision": 1})
        return await original(method, path, **options)

    monkeypatch.setattr(identity, "request", request)
    owner_id, owner = person(["business.staff.manage"], UUID(selected["organization_id"]))
    change = {"schema_version": 1, "operation_id": str(uuid4()), "subject_id": owner_id,
              "organization_id": selected["organization_id"], "expected_revision": 0, "method": "whish",
              "reference": "synthetic_owner_saved", "proof_id": "proof_" + uuid4().hex}
    saved = await client.post("/v1/payout-recipients", params=selected, json=change, headers=owner)
    assert saved.status_code == 200, saved.text
    assert (saved.json()["state"], saved.json()["revision"]) == ("succeeded", 1), saved.text
    assert [answer["organization_id"] for answer in spent] == [selected["organization_id"]]
    read = (await client.get("/v1/payout-recipients", params=selected, headers=owner)).json()
    assert (read["revision"], read["method"], read["reference"]) == (1, "whish", "synthetic_owner_saved"), read


@pytest.mark.asyncio
async def test_a_release_reads_the_account_the_owner_saved(shop, database_url, monkeypatch):
    client, person, order_id, _, _, selected, operator_id, operator = await received(
        shop, database_url, monkeypatch, account=False)
    await window_closed(database_url, order_id)
    before = (await client.get(f"/v1/releases/{order_id}", headers=operator)).json()
    assert before["missing"] == ["recipient_unverified"], before
    await owner_saves_the_account(client, person, selected, monkeypatch)
    preview = await client.get(f"/v1/releases/{order_id}", headers=operator)
    assert preview.status_code == 200 and preview.json()["missing"] == [], preview.text
    source = preview.json()["snapshot"]
    assert (source["recipient_owner_id"], source["recipient_revision"]) == (selected["organization_id"], 1)
    done = await client.post("/v1/releases", json=command(preview.json(), operator_id), headers=operator)
    assert done.status_code == 200 and done.json()["state"] == "paid_out", done.text
    assert await releases(database_url, order_id) == [("release", "confirmed")]


@pytest.mark.asyncio
async def test_the_payouts_list_shows_an_operator_only_their_received_shop_sales(shop, database_url, monkeypatch):
    client, person, order_id, buyer, staff, selected, operator_id, operator = await received(
        shop, database_url, monkeypatch, account=False)
    listed = await client.get("/v1/releases/assigned", headers=operator)
    assert listed.status_code == 200, listed.text
    [item] = listed.json()["items"]
    assert (item["order_id"], item["state"]) == (order_id, "ready")
    # The identity double names no business, so the page falls back to the sale alone.
    assert item["shop_name"] is None
    preview = item["preview"]
    assert preview["snapshot"]["organization_id"] == selected["organization_id"]
    assert preview["snapshot"]["principal_minor"] == 121400
    assert {"recipient_unverified", "window_open"} <= set(preview["missing"]) and preview["closes_at"]
    # The same preview the single-sale read gives, so the page's Release button binds to it.
    single = (await client.get(f"/v1/releases/{order_id}", headers=operator)).json()
    assert single["snapshot"] == preview["snapshot"] and single["missing"] == preview["missing"]
    # Another operator sees none of it; buyers, shop staff and visitors cannot read the list.
    _, stranger = person(roles=["buyer", "operator"])
    assert (await client.get("/v1/releases/assigned", headers=stranger)).json() == {"items": []}
    for headers, status in ((buyer, 403), (staff, 403), ({}, 401)):
        assert (await client.get("/v1/releases/assigned", headers=headers)).status_code == status
    # An operator acting for a business is not acting as the operator.
    with_business_selected(client, monkeypatch, operator_id, selected["organization_id"])
    assert (await client.get("/v1/releases/assigned", headers=operator)).status_code == 403


@pytest.mark.asyncio
async def test_the_payouts_list_leaves_out_a_sale_its_operator_belongs_to(shop, database_url, monkeypatch):
    client, person, order_id, _, _, selected, _, _ = await received(shop, database_url, monkeypatch)
    # A member of the selling business, even assigned, never sees its sale to release.
    member_id, member = person(["business.records.read"], UUID(selected["organization_id"]), ["buyer", "operator"])
    await assign(database_url, order_id, member_id)
    listed = await client.get("/v1/releases/assigned", headers=member)
    assert listed.status_code == 200 and listed.json() == {"items": []}, listed.text


async def finish(database_url, order_id, operator_id, kind, state="pending"):
    """A release or refund already started for the sale, as the money journal records it."""
    await run(database_url,
              "INSERT INTO l13_money_operations(id,order_id,kind,request,money,amount_minor,fee_minor,state,next_actor)"
              " VALUES ($1,$2,$3,'{}'::jsonb,'{}'::jsonb,125000,0,$4,$5)",
              uuid4(), UUID(order_id), kind, state, UUID(operator_id))


@pytest.mark.asyncio
async def test_the_payouts_list_leaves_out_finished_sales_so_open_ones_stay_reachable(shop, database_url, monkeypatch):
    client, _, first, _, _, _, operator_id, operator = await received(shop, database_url, monkeypatch)
    # More finished sales than the list's page of 25 holds, each received before the sales still open.
    finished = [first] + [(await received(shop, database_url, monkeypatch))[2] for _ in range(25)]
    for number, order_id in enumerate(finished):
        await assign(database_url, order_id, operator_id)
        await finish(database_url, order_id, operator_id, "refund" if number % 5 == 0 else "release")
    # A refused release leaves the sale open; so does one with nothing started.
    declined = (await received(shop, database_url, monkeypatch))[2]
    waiting = (await received(shop, database_url, monkeypatch))[2]
    for order_id in (declined, waiting):
        await assign(database_url, order_id, operator_id)
    await finish(database_url, declined, operator_id, "release", "declined")
    listed = await client.get("/v1/releases/assigned", headers=operator)
    assert listed.status_code == 200, listed.text
    assert [item["order_id"] for item in listed.json()["items"]] == [declined, waiting]
