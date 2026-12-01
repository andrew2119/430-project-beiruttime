"""A saved draft whose design was saved again can take the current design and stay the same draft.

Regression for Lab walk 046, step 27: the buyer saved their design in Personalize after attaching it to a
draft. The draft stayed pinned to the older design revision, so reviewing it always answered
"Saved revision changed", and the page had no way to bring that draft up to date: it could not even read
which revision is current. The buyer's consent belongs to the draft, so a new draft is no answer.
"""
from uuid import uuid4

import httpx
import pytest
import pytest_asyncio
from bt_bulkheads import DependencyClient
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings


@pytest_asyncio.fixture
async def catalog(database_access):
    app = create_app(Settings(database_url=database_access.runtime_url, service_name="catalog"))
    app.state.pool = await db.create_pool(database_access.runtime_url)
    buyers, designs = {}, {}

    def upstream(request):
        token = request.headers.get("Authorization", "").removeprefix("Bearer ")
        if request.url.host == "identity":
            return httpx.Response(200, json=buyers[token]) if token in buyers else httpx.Response(401)
        if request.url.host == "options" and request.url.path.startswith("/v1/brand-options/configurations/"):
            # As the Options route answers: only the owner reads a design; with expected_revision it refuses
            # any other revision, and without it it answers the current one.
            entry = designs.get(request.url.path.rsplit("/", 1)[-1])
            if not entry or entry[0] != token:
                return httpx.Response(404)
            expected = request.url.params.get("expected_revision")
            if expected is not None and expected != str(entry[1]["revision"]):
                return httpx.Response(409)
            return httpx.Response(200, json=entry[1])
        if request.url.host == "directory":
            return httpx.Response(200, json={"organization_id": request.url.path.rsplit("/", 1)[-1], "revision": 1,
                                             "display_name": "Sample brand", "kind": "brand", "sample": True,
                                             "capabilities": ["customization"]})
        return httpx.Response(200, json={"items": []})

    app.state.draft_clients = {
        name: DependencyClient(name, "http://" + name, transport=httpx.MockTransport(upstream))
        for name in ("identity", "directory", "options", "communications")
    }
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://catalog")

    def buyer():
        token = str(uuid4())
        buyers[token] = {"actor": {"subject_id": token, "session_id": "proof"}, "roles": ["buyer"]}
        return {"Authorization": "Bearer " + token}

    try:
        yield client, buyer, designs
    finally:
        await client.aclose()
        for dependency in app.state.draft_clients.values():
            await dependency.aclose()
        await app.state.pool.close()


def design(configuration_id, brand_id, revision, color):
    def choice(kind, component, option_id):
        return {
            "kind": kind, "component": component, "option_id": option_id, "option_revision": 1, "reference_ids": [],
            "current": True,
            "definition": {"component": component, "label": {"en": "Sample option", "ar": "خيار تجريبي"},
                           "base_models": ["sample-base"], "calibers": ["sample-caliber"], "available": True,
                           "details": {}},
        }

    return {
        "id": configuration_id, "brand_id": brand_id, "revision": revision, "base_model": "sample-base",
        "caliber": "sample-caliber", "state": "saved_not_submitted", "feasibility": "not_assessed",
        "selections": [choice("color", "case", color), choice("dial", "dial", "11111111-1111-4111-8111-111111111111")],
    }


@pytest.mark.asyncio
async def test_step27_a_draft_behind_its_saved_design_takes_the_current_design_and_keeps_its_id(catalog):
    client, buyer, designs = catalog
    owner, stranger = buyer(), buyer()
    configuration_id, brand_id = str(uuid4()), str(uuid4())
    first_color, second_color = str(uuid4()), str(uuid4())
    designs[configuration_id] = (owner["Authorization"].removeprefix("Bearer "),
                                 design(configuration_id, brand_id, 3, first_color))

    # The buyer attaches revision 3 of their design to a draft, as the walk's draft c01694a6 was.
    draft = {"brand_id": None, "kind": "customization", "watch_context": "undecided", "watch_reference": "",
             "scope_intent": "", "notes": "Private sample note", "options": {},
             "configuration_id": configuration_id, "configuration_revision": 3}
    made = await client.post("/v1/request-drafts", json=draft, headers={**owner, "Idempotency-Key": "attach"})
    assert made.status_code == 200, made.text
    draft_id = made.json()["draft"]["id"]

    # Then saves the design again in Personalize, with a different case colour: the design is now revision 4.
    designs[configuration_id] = (designs[configuration_id][0], design(configuration_id, brand_id, 4, second_color))
    readiness = (await client.get(f"/v1/request-drafts/{draft_id}/readiness", headers=owner)).json()
    assert readiness["configuration"] == {"status": "unavailable", "code": "stale_configuration"}

    # The page can read which revision is current, for the owner only.
    current = await client.get(f"/v1/request-draft-configurations/{configuration_id}", headers=owner)
    assert current.status_code == 200, current.text
    intent = current.json()
    assert (intent["configuration_id"], intent["configuration_revision"], intent["brand_id"]) == (
        configuration_id, 4, brand_id)
    assert intent["options"]["color"] == second_color
    assert (await client.get(f"/v1/request-draft-configurations/{configuration_id}",
                             headers=stranger)).status_code == 409
    pinned = await client.get(f"/v1/request-draft-configurations/{configuration_id}", params={"revision": 3},
                              headers=owner)
    assert pinned.status_code == 409 and pinned.json()["error"]["code"] == "stale_configuration"

    # Saving that current design onto the same draft brings it up to date; its id, and so its consent, stay.
    updated = await client.patch(
        f"/v1/request-drafts/{draft_id}",
        json={**draft, "brand_id": intent["brand_id"], "options": intent["options"],
              "configuration_revision": intent["configuration_revision"], "expected_revision": 1},
        headers={**owner, "Idempotency-Key": "use-current-design"},
    )
    assert updated.status_code == 200, updated.text
    saved = updated.json()["draft"]
    assert (saved["id"], saved["revision"], saved["configuration_revision"]) == (draft_id, 2, 4)
    assert saved["options"]["color"] == second_color and saved["notes"] == "Private sample note"
    readiness = (await client.get(f"/v1/request-drafts/{draft_id}/readiness", headers=owner)).json()
    assert readiness["configuration"]["status"] == "available"
    assert readiness["configuration"]["data"]["configuration_revision"] == 4
