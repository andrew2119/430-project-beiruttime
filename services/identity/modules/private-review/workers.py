"""Authenticated durable delivery; unconfigured destinations remain pending, never simulated."""

import asyncio
import os
from datetime import datetime, timedelta, timezone
import jwt
from bt_bulkheads import DependencyClient
from bt_contracts.catalog.listings.invalidations import CatalogDestination
from bt_events import OutboxRelay


class ReviewClient(DependencyClient):
    async def request(self, method, path, **kwargs):
        return await super().request(
            method, "/internal/v1/inbox/private-review/events", **kwargs
        )


async def run(app, stop):
    key = os.environ.get("BT_EVENT_PRIVATE_KEY", "").replace("\\n", "\n")
    if not key:
        await stop.wait()
        return
    source = app.state.settings.service_name
    catalog_url = os.environ.get("BT_CATALOG_API_URL") or os.environ.get("BT_CATALOG_URL") or "http://catalog:8000"
    clients = {
        "communications-private-review": ReviewClient(
            "communications",
            os.environ.get("BT_COMMUNICATIONS_API_URL", "http://communications:8000"),
            timeout=1.2,
            concurrency=2,
        ),
        "catalog": CatalogDestination(
            DependencyClient("catalog", catalog_url, timeout=5.0, concurrency=2),
            "identity",
        ),
    }

    def headers(destination):
        now = datetime.now(timezone.utc)
        token = jwt.encode(
            {
                "iss": app.state.settings.auth_issuer,
                "aud": "catalog" if destination == "catalog" else "communications",
                "sub": source,
                "type": "service",
                "iat": now,
                "exp": now + timedelta(seconds=60),
            },
            key,
            algorithm="RS256",
        )
        return {"Authorization": "Bearer " + token}

    relay = OutboxRelay(
        app.state.pool, clients, headers=headers, batch_size=8, concurrency=2
    )
    try:
        while not stop.is_set():
            await relay.tick()
            try:
                await asyncio.wait_for(stop.wait(), timeout=2)
            except TimeoutError:
                pass
    finally:
        for client in clients.values():
            await client.aclose()
