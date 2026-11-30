"""One Eligibility runtime; dependency bulkheads live for exactly its lifespan."""
import os
from contextlib import AsyncExitStack, asynccontextmanager
from bt_bulkheads import DependencyClient
from bt_runtime.app.main import create_app as foundation_app
from bt_runtime.app.settings import Settings
from .current import CurrentProvider


def create_app(settings=None):
    settings = settings or Settings()
    settings.auth_public_key = settings.auth_public_key.replace('\\n','\n')
    settings.service_auth_public_key = settings.service_auth_public_key.replace('\\n','\n')
    app = foundation_app(settings)
    original = app.router.lifespan_context

    @asynccontextmanager
    async def lifespan(app):
        async with AsyncExitStack() as resources:
            for name in ('identity', 'catalog', 'pricing'):
                client = DependencyClient(
                    name,
                    os.environ.get('BT_' + name.upper() + '_API_URL', 'http://' + name + ':8000'),
                    timeout=1.2,
                    concurrency=4,
                )
                resources.push_async_callback(client.aclose)
                setattr(app.state, name, client)
            async with original(app):
                app.state.eligibility_current = CurrentProvider(app)
                yield
    app.router.lifespan_context = lifespan
    return app
