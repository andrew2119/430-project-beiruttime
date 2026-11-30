import asyncio
import os
import time
import jwt
from bt_events import OutboxRelay
from .dependencies import clients


class RoutedDestination:
    """A fixed registered event path over the same dependency-owned bulkhead."""

    def __init__(self, client, path):
        self.client, self.path, self.timeout = client, path, client.timeout

    async def request(self, method, _path, **kwargs):
        return await self.client.request(method, self.path, **kwargs)


COMMUNICATIONS_PATHS = {
    "communications-saved-watches": "/internal/v1/saved-watches/price-events",
    "communications-listing-withdrawals": "/internal/v1/saved-watches/withdrawal-events",
    "communications-saved-searches": "/internal/v1/saved-searches/publications",
    "communications-seller-workspace": "/internal/v1/seller-workspace/events",
    "communications-seller-workspace-v2": "/internal/v2/seller-workspace/events",
}


def destinations(app):
    dependencies = clients(app)
    return {"auction": dependencies["auction"]} | {
        name: RoutedDestination(
            dependencies["communications" if name == "communications-seller-workspace" else name], path,
        )
        for name, path in COMMUNICATIONS_PATHS.items()
    }


async def relay(app, stop):

    def headers(destination):
        now = int(time.time())
        token = jwt.encode(
            {
                "sub": "catalog",
                "type": "service",
                "iss": app.state.settings.auth_issuer,
                "aud": "communications" if destination in COMMUNICATIONS_PATHS else "auction",
                "iat": now,
                "exp": now + 60,
            },
            os.environ["BT_SERVICE_AUTH_PRIVATE_KEY"],
            algorithm="RS256",
        )
        return {"Authorization": "Bearer " + token}

    while not stop.is_set():
        if os.getenv("BT_SERVICE_AUTH_PRIVATE_KEY"):
            await OutboxRelay(app.state.pool, destinations(app), headers=headers).tick()
        try:
            await asyncio.wait_for(stop.wait(), timeout=2)
        except TimeoutError:
            pass
