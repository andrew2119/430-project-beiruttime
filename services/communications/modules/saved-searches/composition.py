"""The running service: private saved searches, their publication events and the new-match pass."""
import logging

from fastapi import APIRouter, Depends, Request
from service_app.listing_facts import public_facts

from .events import router as events_router
from .matching import CatalogProvider, Matching
from .routes import router as searches_router


def catalog(app):
    provider = getattr(app.state, 'saved_search_catalog', None)
    if provider is None:
        provider = app.state.saved_search_catalog = CatalogProvider(public_facts(app))
    return provider


async def bind(request: Request):
    catalog(request.app)


router = APIRouter(dependencies=[Depends(bind)])
router.include_router(searches_router)
router.include_router(events_router)


def search_pass(app):
    """The new-match pass, run by the saved lists worker."""
    return 30, Matching(app.state.pool, catalog(app)).check_due, logging.getLogger('communications.saved-searches')
