"""The sprint-1 exclusive reservation race runs against the real exact reservation route."""

import importlib.util
import json
from pathlib import Path
from uuid import UUID

import httpx

REPO = Path(__file__).resolve().parents[4]
SPRINT = REPO / "tests/integration/sprint-1"


def load_runner():
    spec = importlib.util.spec_from_file_location("sprint1_runner", SPRINT / "runner.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


async def test_example_reservation_race_passes_on_the_exact_reservation_route(market):
    app, c, user, service, stock, exact, *_ = market
    watch = await stock()
    buyers = {name: user() for name in ("buyer_a", "buyer_b")}
    scenario = json.loads((SPRINT / "reservation-scenario.example.json").read_text())
    scenario["fixtures"] = {
        "watch": watch["watch_id"],
        "quote_a": exact(watch, buyers["buyer_a"][0]),
        "quote_b": exact(watch, buyers["buyer_b"][0]),
    }
    forwarded = []

    async def gateway(request):
        if request.url.path == "/api/web/v1/identity/v1/accounts/login":
            buyer = str(buyers[json.loads(request.content)["email"]][0])
            return httpx.Response(200, json={"access_token": buyer, "principal": {"actor": {"subject_id": buyer}}})
        prefix = "/api/web/v1/orders"
        if not request.url.path.startswith(prefix + "/"):
            return httpx.Response(404, json={"error": {"code": "not_found"}})
        forwarded.append(request.url.path.removeprefix(prefix))
        headers = {k: request.headers[k] for k in ("Authorization", "Idempotency-Key", "X-Request-ID", "Content-Type")}
        answer = await c.request(
            request.method, request.url.path.removeprefix(prefix), content=request.content, headers=headers
        )
        return httpx.Response(answer.status_code, content=answer.content, headers={"Content-Type": "application/json"})

    runner_module = load_runner()
    runner = runner_module.Runner("http://localhost:3000", scenario, {name: {"email": name} for name in buyers})
    await runner.client.aclose()
    runner.client = httpx.AsyncClient(base_url="http://localhost:3000", transport=httpx.MockTransport(gateway))
    report = await runner.execute()

    assert [(step["id"], step["status"]) for step in report["steps"]] == [("one-watch-race", "passed")], report
    assert forwarded == ["/v1/exact-reservations", "/v1/exact-reservations"]
    order = await app.state.pool.fetchrow("SELECT * FROM l08_orders WHERE watch_id=$1", UUID(watch["watch_id"]))
    assert order["state"] == "awaiting_notification"
    assert str(order["buyer_id"]) in {str(buyer) for buyer, _ in buyers.values()}
    assert await app.state.pool.fetchval("SELECT count(*) FROM l08_orders") == 1
    status = await app.state.pool.fetchval("SELECT status FROM l08_watches WHERE id=$1", UUID(watch["watch_id"]))
    assert status == "reserved"
