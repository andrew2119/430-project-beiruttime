"""Domain runtime with process-owned, separately bounded upstream pools."""
import os
from contextlib import asynccontextmanager
from .discovery import install_discovery
from bt_bulkheads import DependencyClient
from bt_runtime.app.main import create_app as foundation_app


def address(name):
    """A deployment names a peer BT_<NAME>_URL or <NAME>_API_URL; unset means the local network name."""
    key = name.upper().replace('-', '_')
    return os.environ.get(f'BT_{key}_URL') or os.environ.get(f'{key}_API_URL') or f'http://{name}:8000'


def create_app(settings=None):
    install_discovery()
    app = foundation_app(settings)
    original = app.router.lifespan_context
    @asynccontextmanager
    async def lifespan(app):
        clients = {name: DependencyClient(name, address(name), timeout=1.2, concurrency=4)
                   for name in ('identity', 'communications', 'catalog', 'orders', 'service-operations', 'auction')}
        for name, client in clients.items():
            setattr(app.state, name.replace('-', '_'), client)
        try:
            async with original(app):
                yield
        finally:
            for client in clients.values():
                await client.aclose()
    app.router.lifespan_context = lifespan
    return app
