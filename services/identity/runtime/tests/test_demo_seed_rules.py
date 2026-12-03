"""Pure rules of the deploy-applied demo seed: no database, no network, safe to run anywhere.

Identity's handoff key pairs are made here for these tests only and never stored.
"""
import asyncio
import contextlib
import io
import os
import re
import time
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid5
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from bt_runtime import demo_catalogue, demo_seed, demo_seed_deadline
from bt_runtime.app.settings import Settings
from bt_runtime.modules import discover

ON = {demo_seed.SWITCH: demo_seed.SWITCH_VALUE}
ROLES = ("buyer", "seller", "rival", "operator", "staff")
NOWHERE = SimpleNamespace(database_url="postgresql://seed-must-not-connect.invalid/none",
                          modules_path=Path("/seed-must-not-read"))


def key_pair():
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    private = key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    ).decode()
    public = key.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
    ).decode()
    return private, public


def test_switch_acts_only_on_its_two_exact_values():
    assert demo_seed.mode({}) is None and not demo_seed.enabled({})
    assert demo_seed.mode(ON) == "seed" and demo_seed.enabled(ON)
    remove = {demo_seed.SWITCH: demo_seed.REMOVE_VALUE}
    assert demo_seed.mode(remove) == "remove" and not demo_seed.enabled(remove)
    assert (demo_seed.SWITCH_VALUE, demo_seed.REMOVE_VALUE) == ("sample-accounts-only", "remove-sample-accounts")
    warning = f"DEMO SEED switch: ignored; {demo_seed.SWITCH} acts only on its documented values\n"
    for value in ("", "1", "true", "on", "yes", "Sample-Accounts-Only", " sample-accounts-only", "sample-accounts",
                  "remove", "Remove-Sample-Accounts"):
        assert demo_seed.mode({demo_seed.SWITCH: value}) is None
        log = io.StringIO()
        with contextlib.redirect_stderr(log):
            # Any other value does nothing: no module discovery, no connection, no write.
            assert asyncio.run(demo_seed.apply(NOWHERE, {demo_seed.SWITCH: value})) == {}
        # A wrong value gets one fixed warning line that never echoes the value.
        assert log.getvalue() == ("" if value == "" else warning)


def test_switch_off_never_connects_or_discovers():
    assert asyncio.run(demo_seed.apply(NOWHERE, {})) == {}
    assert demo_seed.run(NOWHERE, {}) == {}


def test_a_failure_is_reported_and_never_raised_into_the_deploy():
    broken = SimpleNamespace(database_url=NOWHERE.database_url)  # no modules path: discovery itself fails
    log = io.StringIO()
    with contextlib.redirect_stderr(log):
        assert demo_seed.run(broken, ON) == {"failed": "AttributeError"}
    # One line naming the error class only, never a value.
    assert log.getvalue() == "DEMO SEED seed: failed: AttributeError\n"


def test_the_time_budget_is_bounded():
    assert demo_seed.CONNECT_SECONDS <= 5 and demo_seed.LOCK_MS <= 2000 and demo_seed.STATEMENT_MS <= 5000
    assert demo_seed.TOTAL_SECONDS <= 30 and demo_seed.CLOSE_SECONDS <= 2
    assert demo_seed.IDLE_MS >= demo_seed.STATEMENT_MS

    async def slow():
        await asyncio.sleep(10)
        return {"done": True}

    async def bounded():
        loop = asyncio.get_running_loop()
        started = loop.time()
        result = await demo_seed.bounded(slow(), started + 0.2)
        late = await demo_seed.bounded(slow(), started - 1)
        return result, late, loop.time() - started

    result, late, spent = asyncio.run(bounded())
    assert result == {"failed": "timeout"} and late == {"skipped": "time"} and spent < 2


def test_busy_and_errors_become_results():
    async def busy():
        raise demo_seed.Busy("scope")

    async def broken():
        raise RuntimeError("never shown")

    async def both():
        deadline = asyncio.get_running_loop().time() + 5
        return await demo_seed.bounded(busy(), deadline), await demo_seed.bounded(broken(), deadline)

    assert asyncio.run(both()) == ({"skipped": "busy"}, {"failed": "RuntimeError"})


def test_abandoned_work_never_holds_the_process():
    executor = demo_seed.AbandonedThreads()
    future = executor.submit(lambda: 7)
    assert future.result(timeout=5) == 7
    assert executor.shutdown(wait=True) is None


def test_ownership_record_keys_and_proof():
    assert demo_seed.row_key({"id": demo_seed.ACTOR}) == '{"id": "96403f23-f325-5330-83cc-1762a35304f1"}'
    assert demo_seed.row_key({"variant": "thumb", "media_id": 5}) == '{"media_id": "5", "variant": "thumb"}'
    assert demo_seed.written_here("t") == "t.xmin::text::bigint = pg_current_xact_id()::text::bigint % 4294967296"
    assert demo_seed.quote('a"b') == '"a""b"'
    assert demo_seed.table_name("identity_accounts") == '"identity_accounts"'
    for bad in ("Identity", "identity accounts", "x;drop", ""):
        with pytest.raises(ValueError):
            demo_seed.table_name(bad)


def test_sample_accounts_are_fixed_named_and_distinct():
    found = demo_seed.accounts()
    assert [(item.sample_set, item.role) for item in found] == [
        (sample_set, role) for sample_set in ("demo", "click-test") for role in ROLES
    ]
    assert len(found) == len({item.id for item in found}) == len({item.email for item in found}) == 10
    assert len({item.display_name for item in found}) == 10
    for item in found:
        assert item.id == demo_seed.seed_id(item.key) == uuid5(demo_seed.NAMESPACE, item.key)
        assert re.fullmatch(r"DEMO-SEED-(DEMO|CLICK-TEST)-ACCOUNT-(BUYER|SELLER|RIVAL|OPERATOR|STAFF)", item.key)
        assert item.email == f"{item.role}.{item.sample_set}@example.test"
        # Made-up first and last names; the ownership record, never the name, marks a seed row.
        assert re.fullmatch(r"[A-Z][a-z]+ [A-Z][a-z]+", item.display_name) and len(item.display_name) <= 100
        assert "demo" not in item.display_name.lower()
    assert demo_seed.accounts() == found
    assert demo_seed.account("click-test", "seller").email == "seller.click-test@example.test"
    assert {item.role: item.display_name for item in demo_seed.accounts() if item.sample_set == "demo"} == {
        "buyer": "Karim Nassar", "seller": "Lina Saab", "rival": "Ziad Mansour", "operator": "Nour Bitar",
        "staff": "Elie Daher"}
    assert {item.role: item.display_name for item in demo_seed.accounts() if item.sample_set == "click-test"} == {
        "buyer": "Rania Moussa", "seller": "Fadi Najjar", "rival": "Hiba Tannous", "operator": "Samir Azar",
        "staff": "Joelle Ghanem"}


def test_ids_are_pinned_for_the_sign_in_allowlist():
    # The password-free sample links bind to these exact ids; changing one strands its link.
    assert str(demo_seed.NAMESPACE) == "51ba9d9c-94a2-5604-9c6d-6d0bf31b6409"
    pinned = {
        ("demo", "buyer"): "f45cd555-8b5c-5a27-905c-1fd480191ca6",
        ("demo", "seller"): "b8151b1f-a571-55cf-9b20-0d266c309882",
        ("demo", "rival"): "3d387941-eb86-5b5a-b38f-cfabec73de8b",
        ("click-test", "buyer"): "5068845e-5c35-53e6-9566-86d5879e69b0",
        ("click-test", "seller"): "9489caa0-ab50-5674-bd38-dd896d3d5f72",
        ("click-test", "rival"): "a6c02e3d-e284-5a6d-a44e-1a5ec9a1b303",
        ("demo", "operator"): "57d4a5f4-3728-5524-b31f-81949adfea7c",
        ("demo", "staff"): "27fe364e-a31a-5e87-bd1b-5849dd4a217c",
        ("click-test", "operator"): "67eca4e3-9cee-54ee-b3cb-d6618352df01",
        ("click-test", "staff"): "2b35cdec-1c4c-5196-a772-b7db3c3e7400",
    }
    assert {(item.sample_set, item.role): str(item.id) for item in demo_seed.accounts()} == pinned
    # The sample data layer and the sign-in links read these too.
    assert str(demo_seed.ACTOR) == "96403f23-f325-5330-83cc-1762a35304f1"
    assert {item.sample_set: (str(item.id), str(item.membership_id)) for item in demo_seed.businesses()} == {
        "demo": ("5a39864f-1ad9-5383-9a7b-d4f2e2425f0e", "b9112267-4028-5c9a-b2cc-2e1042de5aa1"),
        "click-test": ("fe3eea0b-92f2-5c16-9b01-9a0fd0e54f13", "01750097-71ac-5258-9f56-d0ddf7b9574e"),
    }
    # A catalogue watch's ids come from its own key the same way, so they hold as long as its item does.
    for item in demo_seed.catalogue():
        assert (item.sample_set, item.key) == ("demo", f"DEMO-SEED-DEMO-LISTING-{item.item.upper()}")
        assert (item.id, item.watch_id, item.photo_id) == (
            demo_seed.seed_id(item.key), demo_seed.seed_id(item.key + ":watch"), demo_seed.seed_id(item.key + ":photo"))
    assert {(item.sample_set, item.item): str(item.id) for item in demo_seed.listings() if not item.catalogue} == {
        ("demo", "auction"): "49f03e8c-fd6e-5579-ac02-c8058d380433",
        ("demo", "buy-now"): "5df1567e-30a8-51e0-b5b0-72d4e2aaa976",
        ("demo", "spare"): "1c672bab-cb34-51da-9004-d5d6c6e78677",
        ("click-test", "auction"): "07552b9e-75be-550d-9e12-8a4205f019ea",
        ("click-test", "buy-now"): "bada9761-162f-50f2-9e02-8966fbe2fb02",
        ("click-test", "spare"): "a8be7b30-74f2-5105-a720-a531f601b83c",
    }


def test_each_set_has_its_own_sample_business_and_drafts():
    found = demo_seed.businesses()
    assert [item.sample_set for item in found] == ["demo", "click-test"]
    assert [item.public_name for item in found] == ["Watch Me Lebanon", "Sanawbar Watch House"]
    assert [item.key for item in found] == ["DEMO-SEED-DEMO-BUSINESS-WATCHME", "DEMO-SEED-CLICK-TEST-BUSINESS-DEALER"]
    # The demo staff keeps its earlier membership; the one at Watch Me Lebanon has a key of its own.
    assert [item.membership_key for item in found] == ["DEMO-SEED-DEMO-MEMBERSHIP-STAFF-WATCHME",
                                                      "DEMO-SEED-CLICK-TEST-MEMBERSHIP-STAFF"]
    for item in found:
        assert (item.kind, item.capabilities) == ("dealer", ("sales",))
        assert item.id == demo_seed.seed_id(item.key)
        assert item.membership_id == demo_seed.seed_id(item.membership_key)
        assert "demo" not in item.public_name.lower() and item.public_name.isascii()
        assert 2 <= len(item.public_name) <= 120
    # Staff may keep and sell that business's stock and read its records; never manage staff or jobs.
    assert demo_seed.STAFF_CAPABILITIES == ("business.stock.write", "business.records.read")
    drafts = demo_seed.listings()
    assert drafts == demo_seed.listings()
    # The storyline's three drafts in each set; the demo set's catalogue watches follow them.
    assert [item for item in drafts if not item.catalogue] == drafts[:6]
    assert drafts[6:] == demo_seed.catalogue() and {item.sample_set for item in drafts[6:]} <= {"demo"}
    assert {(item.sample_set, item.item, item.seller) for item in drafts[:6]} == {
        (sample_set, item, seller) for sample_set in ("demo", "click-test")
        for item, seller in (("auction", "private"), ("buy-now", "dealer"), ("spare", "dealer"))
    }
    ids = [value for item in drafts for value in (item.id, item.watch_id, item.photo_id)]
    ids += [value for item in found for value in (item.id, item.membership_id)]
    ids += [item.id for item in demo_seed.accounts()] + [demo_seed.ACTOR]
    assert len(ids) == len(set(ids))
    for item in drafts:
        assert item.key == f"DEMO-SEED-{item.sample_set.upper()}-LISTING-{item.item.upper()}"
        # Never the app's own DEMO-WATCH import keys, so the two can never collide.
        assert not re.fullmatch(r"DEMO-WATCH-0[1-6]", item.key)
    # The seed's recorded actor is never one of its accounts.
    assert demo_seed.ACTOR not in {item.id for item in demo_seed.accounts()}


def test_each_handoff_vouches_for_exactly_one_holder_of_one_set():
    assert set(demo_seed.HOLDERS.values()) == {"seller", "staff"}
    assert (demo_seed.HANDOFF_AUDIENCE, demo_seed.HANDOFF_DESTINATION) == ("catalog", "catalog-demo-seed")
    assert re.fullmatch(r"[a-z][a-z0-9.-]+\.v[1-9][0-9]*", demo_seed.HANDOFF_TYPE)
    keys = set()
    for sample_set in demo_seed.SETS:
        business = demo_seed.business(sample_set)
        for holder in demo_seed.HOLDERS.values():
            person = demo_seed.account(sample_set, holder)
            for state in ("ready", "withdrawn"):
                assert demo_seed.handoff_data(sample_set, holder, state) == {
                    "sample_set": sample_set,
                    "holder": holder,
                    "subject_id": str(person.id),
                    "business_id": str(business.id) if holder == "staff" else None,
                    "state": state,
                }
            for state in ("revoked", "Ready", ""):
                with pytest.raises(ValueError):
                    demo_seed.handoff_data(sample_set, holder, state)
            keys.add(demo_seed.handoff_key(sample_set, holder))
    assert len(keys) == 4 and all(re.fullmatch(r"DEMO-SEED-[A-Z0-9-]+", key) for key in keys)
    assert not keys & {item.key for item in demo_seed.accounts()}
    # Catalog acts on a handoff for at most half an hour, so a later deploy of Identity renews it; a few
    # minutes of clock difference between the two services are allowed, never more.
    assert demo_seed.HANDOFF_STATES == ("ready", "withdrawn")
    assert (demo_seed.HANDOFF_FRESH_SECONDS, demo_seed.HANDOFF_SKEW_SECONDS) == (1800, 120)


def test_identity_signs_a_handoff_only_with_its_own_disposable_key():
    private, public = key_pair()
    other_private, other_public = key_pair()
    name = demo_seed.HANDOFF_PRIVATE_KEY
    # Unset, nothing is signed, so nothing is sent.
    for unset in ({}, {name: ""}, {name: " \n"}):
        assert demo_seed.handoff_signing_key(unset) is None
    assert demo_seed.handoff_signing_key({name: private}) == private.strip()
    assert demo_seed.handoff_signing_key({name: private.replace("\n", "\\n")}) == private.strip()
    # Identity's other keys may sit beside it, as long as none of them is its pair.
    assert demo_seed.handoff_signing_key(
        {name: private, "BT_EVENT_PRIVATE_KEY": other_private, "BT_AUTH_PRIVATE_KEY": other_private,
         "BT_SERVICE_AUTH_PUBLIC_KEY": other_public}) == private.strip()
    for wrong in (
        {name: "not a key"},
        # The public half in its place, or Identity's event, token or service verifying key standing in for it.
        {name: public},
        {name: private, "BT_EVENT_PRIVATE_KEY": private},
        {name: private, "BT_AUTH_PRIVATE_KEY": private.replace("\n", "\\n")},
        {name: private, "BT_SERVICE_AUTH_PUBLIC_KEY": public},
    ):
        with pytest.raises(demo_seed.HandoffKey):
            demo_seed.handoff_signing_key(wrong)
    # Each handoff carries Identity's order and an assertion over exactly its fields that only its pair verifies.
    event = demo_seed.handoff_event(private, "demo", "staff", "ready", 5)
    data = dict(event.data)
    seq, assertion = data.pop("seq"), data.pop("assertion")
    assert seq == 5 and data == demo_seed.handoff_data("demo", "staff", "ready")
    assert (event.type, event.source, event.subject, event.request_id) == (
        demo_seed.HANDOFF_TYPE, "identity", data["subject_id"], demo_seed.REQUEST_ID)
    assert demo_seed.verify_handoff(public, assertion, event.id, 5, data, event.time)
    assert not demo_seed.verify_handoff(other_public, assertion, event.id, 5, data, event.time)
    assert not demo_seed.verify_handoff(public, assertion, event.id, 6, data, event.time)


def test_only_identitys_membership_module_has_a_removal_step():
    modules = discover(Settings(database_url="postgresql://unused/unused", service_name="identity").modules_path)
    steps = {item.id: item.fixtures[demo_seed.REMOVE_ENTRY] for item in modules
             if demo_seed.REMOVE_ENTRY in item.fixtures}
    assert demo_seed.REMOVE_ENTRY == "deploy-remove"
    assert steps == {"L02.membership": "deploy_seed.py:withdraw"}


def test_a_seed_is_complete_only_when_every_step_put_its_rows_in_place():
    assert demo_seed.complete({"created": 2, "kept": 8, "handoff_sent": 4, "foreign": 0, "handoff_waiting": 0})
    assert demo_seed.complete({"attached": 3, "unchanged": 3, "waiting": 0})
    for result in ({"created": 9, "foreign": 1}, {"handoff_sent": 3, "handoff_withdrawn": 1},
                   {"handoff_busy": 1}, {"handoff_unsigned": 4}, {"created": 2, "handoff_unsigned": 4},
                   {"waiting": 2}, {"skipped": "busy"}, {"failed": "timeout"},
                   {"skipped": "switch"}, None, "done"):
        assert not demo_seed.complete(result)
    assert demo_seed.COMPLETE_COUNTS == ("created", "kept", "attached", "published", "unchanged", "handoff_sent")


def test_the_sign_in_owner_check_is_only_for_the_sample_sign_in_roles():
    # The Operator tab is its own separately reviewed link (decision 252): never a seed sign-in.
    assert demo_seed.SIGN_IN_ROLES == ("buyer", "seller", "rival", "staff", "approver", "brand-staff")
    assert demo_seed.SAMPLE_STAFF == ("approver", "brand-staff")
    # The brand approver is the demo set's own shop staff member, so it is the demo set's only: the click-test set
    # has no approver to sign in, and the other shop staff are never sign-in accounts.
    approver = demo_seed.sign_in_account("demo", "approver")
    assert (approver.display_name, approver.email) == ("Rami Haddad", "approver.demo@example.test")
    assert str(approver.id) == "8dec47be-0192-5554-b345-95c3946ee9ca"
    assessor = demo_seed.sign_in_account("demo", "brand-staff")
    assert (assessor.display_name, assessor.email) == ("Nadim Azar", "brand-staff.demo@example.test")
    assert str(assessor.id) == "13b4df53-6622-5309-ba3d-78008f625338"
    assert demo_seed.sign_in_account("demo", "buyer") == demo_seed.account("demo", "buyer")
    for sample_set, role in (("demo", "operator"), ("live", "buyer"), ("demo", "admin"), ("", ""),
                             ("click-test", "approver"), ("click-test", "brand-staff"), ("demo", "service-staff"),
                             ("demo", "brand-quality")):
        with pytest.raises(ValueError):
            # Refused before it touches the transaction.
            asyncio.run(demo_seed.account_owner(None, sample_set, role))


def test_the_hard_deadline_bounds_the_whole_optional_seed():
    # One switch for both; the child is this module, and the seed's own budget ends well inside the hard limit.
    assert demo_seed.SWITCH is demo_seed_deadline.SWITCH
    assert demo_seed_deadline.CHILD == demo_seed_deadline.__name__
    assert demo_seed.TOTAL_SECONDS + demo_seed.CLOSE_SECONDS < demo_seed_deadline.HARD_SECONDS
    assert demo_seed_deadline.BOUND_SECONDS == 43
    # Unset, the migration step starts no child at all.
    started = time.monotonic()
    assert demo_seed_deadline.supervise({}) is None
    assert time.monotonic() - started < 1


def test_the_supervisor_stops_a_stalled_seed_and_ignores_a_failed_one(tmp_path, monkeypatch, capfd):
    mark = tmp_path / "stalled.pid"
    (tmp_path / "seed_stall_probe.py").write_text(
        "import os, time\n"
        "open(os.environ['STALL_MARK'], 'w').write(str(os.getpid()))\n"
        "print('seed started', flush=True)\n"
        "time.sleep(3600)\n"
    )
    (tmp_path / "seed_failed_probe.py").write_text("print('seed failing', flush=True)\nraise SystemExit(3)\n")
    environ = {demo_seed.SWITCH: demo_seed.SWITCH_VALUE, "PYTHONPATH": str(tmp_path), "STALL_MARK": str(mark)}
    monkeypatch.setattr(demo_seed_deadline, "HARD_SECONDS", 1)
    monkeypatch.setattr(demo_seed_deadline, "CHILD", "seed_stall_probe")
    capfd.readouterr()
    started = time.monotonic()
    assert demo_seed_deadline.supervise(environ) is None
    spent = time.monotonic() - started
    assert 1 <= spent < 1 + demo_seed_deadline.REAP_SECONDS + demo_seed_deadline.RELAY_SECONDS + 2
    # Its lines reach the deploy log, then the one stop note; the child is killed and reaped.
    assert capfd.readouterr().err == "seed started\n" + demo_seed_deadline.STOPPED.decode()
    with pytest.raises(ProcessLookupError):
        os.kill(int(mark.read_text()), 0)
    # A child that fails, or cannot even start its module, is ignored: the step goes on once it ends.
    monkeypatch.setattr(demo_seed_deadline, "HARD_SECONDS", 30)
    for child, line in (("seed_failed_probe", "seed failing"), ("seed_missing_probe", "No module named")):
        monkeypatch.setattr(demo_seed_deadline, "CHILD", child)
        started = time.monotonic()
        assert demo_seed_deadline.supervise(environ) is None
        assert time.monotonic() - started < 10
        assert line in capfd.readouterr().err


def test_the_demo_set_profiles_are_the_listed_businesses_only():
    found = demo_seed.profiles()
    assert {item.sample_set for item in found} == {"demo"}
    # Pinned with the business list's ids and exact public names; the two left out stay out.
    assert {item.public_name: str(item.id) for item in found} == {
        "A&S Chronora": "d1d52f75-2e12-5f79-a912-bd1817a0b9f2",
        "Boutique961": "4d55a3ed-99d8-5bac-b9be-761ec63bda3d",
        "Avant Watch Gallery": "ce1cc689-2509-583c-b68c-43957df9c247",
        "Maison Cadrans": "cf8cd6ed-2807-5d90-9845-0eb928288245",
        "Atamian": "3bc6d4da-795f-5563-be56-ae7b8bddc58a",
        "H.G. Yessayan & Co.": "8eea7aea-2b4b-5f71-9cbc-28928cd0d61f",
        "Cartier boutique, AISHTI by the Sea": "493775f6-96bf-53eb-997a-fd55be2bab31",
        "Chronaq": "fa7a47ed-a18a-555f-8703-3b0cbaeaadff",
        "Tedoro": "888d75c9-affa-5c3e-a4f6-c16de7206926",
        "Maison Tabbah": "86f00473-c270-5372-91a3-daffdf452178",
        "Mouawad": "e78a5679-b3ac-5b41-a23a-429c8fcf621b",
    }
    staff = {item.id for item in demo_seed.businesses()}
    for item in found:
        assert item.id == demo_seed.seed_id(item.key) and item.id not in staff
        assert item.kind in ("dealer", "brand") and set(item.capabilities) <= {"sales", "customization", "servicing"}
        assert not (item.kind == "dealer" and "customization" in item.capabilities)
    # Care jobs go to Maison Cadrans; only Chronaq offers customization.
    assert [item.public_name for item in found if "customization" in item.capabilities] == ["Chronaq"]
    assert "servicing" in next(item for item in found if item.public_name == "Maison Cadrans").capabilities


def test_the_made_up_customization_brand_matches_its_data_file():
    demo = next(path for path in Path(__file__).resolve().parents if (path / "demo" / "customization.json").is_file())
    data = demo_seed.customization({"BT_DEMO_ROOT": str(demo / "demo")})
    brand = demo_seed.customization_brand()
    assert str(brand.id) == data["brand"]["id"] == "20e9a782-02a0-5f64-b75b-dda7e66f442c"
    assert (brand.legal_name, brand.public_name) == ("Atelier Arz demonstration brand", "Atelier Arz")
    assert (brand.kind, brand.capabilities, brand.sample_set) == ("brand", ("customization",), "demo")
    # Fictional and apart: never one of the listed real businesses or the staff business.
    assert brand.id not in {item.id for item in (*demo_seed.profiles(), *demo_seed.businesses())}
    assert {item["kind"] for item in data["options"]} <= {"color", "material", "dial", "sophistication", "engraving"}
    assert len({(item["kind"], item["id"]) for item in data["options"]}) == len(data["options"]) == 49


def test_the_customization_file_must_name_the_made_up_brand(tmp_path):
    (tmp_path / "customization.json").write_text('{"version": 1, "brand": {"id": "00000000-0000-0000-0000-000000000000"}}')
    with pytest.raises(ValueError, match="another brand"):
        demo_seed.customization({"BT_DEMO_ROOT": str(tmp_path)})
    with pytest.raises(FileNotFoundError):
        demo_seed.customization({"BT_DEMO_ROOT": str(tmp_path / "missing")})


def test_the_made_up_shop_staff_each_work_at_their_one_listed_shop():
    """Decision 307: Maya Haddad at Maison Cadrans, Dana Khalil at Boutique961 and Nadim Azar at the made-up brand
    Atelier Arz, each a member of that one business only; Rami Haddad, the brand approver, also at Atelier Arz."""
    found = demo_seed.shop_staff()
    assert [(item.account.display_name, item.business.public_name) for item in found[:5]] == [
        ("Maya Haddad", "Maison Cadrans"), ("Dana Khalil", "Boutique961"), ("Nadim Azar", "Atelier Arz"),
        ("Rami Haddad", "Atelier Arz"), ("Hana Sleiman", "Atelier Arz")]
    maya, dana, nadim, rami, hana = found[:5]
    # The made-up staff who list the other selling profiles' catalogue watches follow, each at the one profile
    # they list for and only while the catalogue has watches for it; they keep stock as the sample staff do.
    listed = demo_catalogue.listed("demo")
    assert [(item.account.role, item.account.display_name, item.business.key) for item in found[5:]] == [
        (role, name, demo_seed.demo_key("demo", "business", item))
        for role, name, item in demo_catalogue.SELLING_STAFF["demo"] if item in listed]
    assert all(item.capabilities == demo_seed.STAFF_CAPABILITIES for item in found[5:])
    assert str(maya.account.id) == "ad08e1d8-e95a-51c6-be08-6943bf24f648"
    assert str(maya.membership_id) == "475edb5a-d1ee-5829-bccc-9be44b4936a8"
    assert str(maya.business.id) == "cf8cd6ed-2807-5d90-9845-0eb928288245"
    assert str(dana.business.id) == "4d55a3ed-99d8-5bac-b9be-761ec63bda3d"
    # Maya runs care jobs at the service shop; Dana keeps the dealer's stock, as the sample staff do.
    assert maya.capabilities == ("business.stock.write", "business.jobs.write", "business.records.read")
    assert dana.capabilities == demo_seed.STAFF_CAPABILITIES and "business.jobs.write" not in dana.capabilities
    # Nadim moves the brand's personal-order jobs on and reads its records; the brand sells nothing, so no stock.
    assert nadim.business == demo_seed.customization_brand()
    assert nadim.capabilities == ("business.jobs.write", "business.records.read")
    # Rami approves the brand's personal orders: the same brand and permissions as Nadim, as another person.
    assert rami.business == demo_seed.customization_brand() and rami.capabilities == nadim.capabilities
    assert (rami.account.role, rami.account.email) == ("approver", "approver.demo@example.test")
    assert hana.business == demo_seed.customization_brand() and hana.capabilities == nadim.capabilities
    assert hana.account.role not in demo_seed.SIGN_IN_ROLES and hana.account.email.endswith("@example.test")
    assert (maya.scope, dana.scope, nadim.scope) == (
        demo_seed.SHOP_SCOPES[(True, True)], demo_seed.SHOP_SCOPES[(True, False)], demo_seed.SHOP_SCOPES[(False, True)])
    # Their own accounts: never a sample tab's, a sample business's staff or each other's.
    seeded = {item.id for item in demo_seed.accounts()}
    ids = {item.account.id for item in found} | {item.membership_id for item in found}
    assert len(ids) == 2 * len(found) and not ids & seeded
    assert {item.account.sample_set for item in found} == {"demo"} and demo_seed.SHOP_STAFF["click-test"] == ()
    assert all(item.account.role not in demo_seed.ROLES for item in found)
    assert {item.business.id for item in found} <= {item.id for item in demo_seed.profiles()} | {
        demo_seed.customization_brand().id}


def test_a_shop_staff_member_needs_a_shop_that_takes_their_work(monkeypatch):
    """The seed keeps the app's own grant rules: jobs only where a shop services, stock only where it sells."""
    monkeypatch.setitem(demo_seed.SHOP_STAFF, "demo", (("sales-staff", "Dana Khalil", "boutique961",
                                                        ("business.jobs.write",)),))
    with pytest.raises(ValueError, match="unsupported"):
        demo_seed.shop_staff()
    monkeypatch.setitem(demo_seed.SHOP_STAFF, "demo", (("staff", "Dana Khalil", "boutique961", ()),))
    with pytest.raises(ValueError, match="unsupported"):
        demo_seed.shop_staff()
    # The made-up brand sells nothing, so no stock there; and a member who may do neither has no place.
    monkeypatch.setitem(demo_seed.SHOP_STAFF, "demo", (("brand-staff", "Nadim Azar", demo_seed.CUSTOMIZATION_ITEM,
                                                        demo_seed.STAFF_CAPABILITIES),))
    with pytest.raises(ValueError, match="unsupported"):
        demo_seed.shop_staff()
    monkeypatch.setitem(demo_seed.SHOP_STAFF, "demo", (("brand-staff", "Nadim Azar", demo_seed.CUSTOMIZATION_ITEM,
                                                        ("business.records.read",)),))
    with pytest.raises(ValueError, match="unsupported"):
        demo_seed.shop_staff()


def test_only_each_sets_buyer_and_rival_get_a_sample_contact():
    found = demo_seed.contact_accounts()
    assert sorted((item.sample_set, item.role) for item in found) == sorted(
        (sample_set, role) for sample_set in demo_seed.SETS for role in ("buyer", "rival"))


def test_the_brand_has_three_different_job_staff_to_assess_approve_and_check_quality():
    """The people a personal order needs are three different members who hold the jobs permission in the brand the
    request goes to (services/service-operations request-assignments: people_not_distinct, not_current_staff). The
    Lab's brand steps sign in as the brand's own team, never as a run's shop staff, who are not its members."""
    brand = demo_seed.customization_brand()
    team = [item for item in demo_seed.shop_staff() if item.business == brand and "business.jobs.write" in item.capabilities]
    assert [item.account.display_name for item in team] == ["Nadim Azar", "Rami Haddad", "Hana Sleiman"]
    assert len({item.account.id for item in team}) == len({item.account.display_name for item in team}) == 3
    # The assessor and the approver each have a sample tab; the quality reviewer needs none, only a place.
    assert {item.account.role for item in team if item.account.role in demo_seed.SAMPLE_STAFF} == {"brand-staff", "approver"}
    # A run's shop is its own business, never the brand: it lists for care, so its one staff member also works jobs.
    run_staff = demo_seed.run_business("run-0123abcd")
    assert run_staff.id != brand.id and "business.jobs.write" not in demo_seed.STAFF_CAPABILITIES
    assert run_staff.capabilities == ("sales", "servicing")
    assert demo_seed.RUN_STAFF_CAPABILITIES == (*demo_seed.STAFF_CAPABILITIES, "business.jobs.write")
