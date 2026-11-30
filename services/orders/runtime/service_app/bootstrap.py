"""Orders process composition for the complete lane range."""

import os
import re
from contextlib import asynccontextmanager
from dataclasses import dataclass, fields
from importlib import import_module

from bt_runtime import modules

# Apply before application construction and before migration planning. Both shared
# consumers resolve these validators from the same discovery module.
modules.MODULE_ID = re.compile(r'^L(?:0[0-9]|1[0-9]|2[0-5])\.[a-z][a-z0-9.-]+$')
modules.MIGRATION = re.compile(r'^L(?:0[0-9]|1[0-9]|2[0-5])_[0-9]{4}_[a-z0-9_]+\.sql$')


@dataclass(frozen=True, kw_only=True)
class CurrentSources:
    """Authoritative providers supplied by the Orders host."""

    job_allocation_authority: object = None
    catalog_job_authority: object = None
    brand_job_current_reader: object = None
    custody_current_reader: object = None
    refund_current_provider: object = None
    release_current_provider: object = None
    payout_recipient_identity: object = None
    service_job_authority: object = None
    inspection_assignment: object = None
    sale_custody_terms: object = None
    intake_authority: object = None
    outside_intake_authority: object = None
    money_policy_reader: object = None
    dispute_hold_authority: object = None
    sale_remedy_authority: object = None
    operation_provenance_reader: object = None


def create_app(settings=None, *, current_sources: CurrentSources | None = None):
    from bt_runtime.app.main import create_app as runtime_app
    from bt_runtime.app.settings import Settings

    settings = settings or Settings(service_name="orders")
    if settings.service_name != "orders":
        raise ValueError("Orders requires its own service identity")
    app = runtime_app(settings)
    configure_orders(app, current_sources=current_sources)
    return app


def configure_orders(app, *, current_sources: CurrentSources | None = None):
    if getattr(app.state, 'orders_configured', False):
        return
    settings = app.state.settings
    if settings.service_name != "orders":
        raise ValueError("Orders requires its own service identity")
    from asyncpg import LockNotAvailableError
    from bt_contracts_core.errors import PublicError

    async def retry_locked(request, error):
        unavailable = PublicError('order_busy', 'Retry the original operation. أعد محاولة العملية نفسها.', status=503)
        return await app.exception_handlers[PublicError](request, unavailable)

    if PublicError in app.exception_handlers:
        app.add_exception_handler(LockNotAvailableError, retry_locked)
    if current_sources is None:
        from service_app.authority_transport import AuthorityTransport

        transport = AuthorityTransport()
        sources = deployed_sources(settings, transport=transport)
        native_lifespan = app.router.lifespan_context

        @asynccontextmanager
        async def lifespan(application):
            try:
                async with native_lifespan(application) as state:
                    yield state
            finally:
                await transport.close()

        app.router.lifespan_context = lifespan
    else:
        sources = current_sources
    for port in fields(sources):
        setattr(app.state, port.name, getattr(sources, port.name))
    for module in app.state.modules:
        if module.id == "L24.releases":
            journal = module.load("journal.py:Journal")
            releases = journal(None, sources.release_current_provider, sources.money_policy_reader)
            app.state.release_reservation_guard = releases.reservation_guard
            app.state.release_transfer_binder = releases.bind_transfer
            app.state.release_settlement_guard = releases.settlement_guard
            break
    app.state.native_callback_capture_enabled = os.environ.get('BT_NATIVE_CALLBACK_CAPTURE') == '1'
    app.state.orders_configured = True


def deployed_sources(settings, *, transport=None):
    """Load the host's transaction-bound current authority implementations."""
    reference = os.environ.get("BT_ORDERS_CURRENT_SOURCES_FACTORY")
    if reference is None:
        discovered = {module.id: module for module in modules.discover(settings.modules_path)}
        custody = discovered.get('L24.custody')
        if custody is not None:
            from service_app.current_sources import compose

            payout = discovered.get('L24.payout-recipients')
            recipients = payout.load('native.py:JournalRecipients')() if payout is not None else None
            owned = discovered.get('L24.owned-watch')
            owned_watch_reader = owned.load('native.py:completed_base') if owned is not None else None
            return compose(CurrentSources, custody.load('domain.py:Facts'), transport, recipients=recipients,
                           owned_watch_reader=owned_watch_reader)
        return CurrentSources()
    module_name, separator, factory_name = reference.partition(":")
    if not separator or not module_name or not factory_name.isidentifier():
        raise ValueError("Invalid Orders current sources factory")
    factory = getattr(import_module(module_name), factory_name)
    sources = factory(settings)
    if not isinstance(sources, CurrentSources):
        raise TypeError("Orders current sources factory must return CurrentSources")
    return sources
