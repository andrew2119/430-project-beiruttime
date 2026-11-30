"""Switches external cleaning on: customer routes over the saved service choice, plus the business quote."""
import importlib.util
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, ConfigDict, Field, StrictInt, field_validator

from bt_contracts_core.errors import PublicError
from . import quotes
from .domain import Denied
from .routes import make_router
from .store import Store

_spec = importlib.util.spec_from_file_location(
    'bt_care_cases_shared', Path(__file__).parents[1] / 'care-cases' / 'shared.py')
_shared = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_shared)
cases, identity = _shared.load('case'), _shared.load('identity')


def clock():
    return datetime.now(timezone.utc)


class Provider:
    def __init__(self, store):
        self.store = store

    @asynccontextmanager
    async def current(self, person, subject):
        # One connection answers the whole request, so nobody else changes this request meanwhile.
        async with self.store.held(subject) as connection:
            customer = person.actor.subject_id
            case = await cases.current_case(connection, customer, lock=True)
            if case is None or case.request_id != subject:
                raise Denied('denied')
            record = await self.store.read(subject)
            quote = None
            if record and record.state == 'requested':
                quote = await quotes.approved_quote(connection, record, case.profile_revision, clock())
            yield {'actor_id': customer, 'subject_id': subject, 'watch_id': case.watch_id,
                   'organization_id': case.organization_id, 'source_revision': case.revision, 'policy_revision': 1,
                   'authorized': True, 'supported': case.offers(quotes.CAPABILITY),
                   'quote': quote}


store = Store(None)


async def signed_in(request: Request):
    store.pool = request.app.state.pool
    return await identity.customer(request)


router = APIRouter()
router.include_router(make_router(store, Provider(store), signed_in))
business = APIRouter(prefix='/v1/cleaning/business', tags=['external cleaning'])


class QuoteBody(BaseModel):
    model_config = ConfigDict(extra='forbid')
    quote_id: UUID
    request_revision: StrictInt = Field(ge=1, le=2147483646)
    process: str = Field(min_length=1, max_length=2000)
    limitations: str = Field(min_length=1, max_length=2000)
    lead_time: str = Field(min_length=1, max_length=1000)
    terms: str = Field(min_length=1, max_length=4000)
    price_minor: StrictInt = Field(ge=0, le=999999999999)

    @field_validator('process', 'limitations', 'lead_time', 'terms')
    @classmethod
    def meaningful(cls, value):
        if not value.strip():
            raise ValueError('Meaningful text required')
        return value


class Approval(BaseModel):
    model_config = ConfigDict(extra='forbid')
    quote_id: UUID


def refusal(error: Denied):
    status = 403 if error.code == 'denied' else 409
    return PublicError(error.code, 'Review the current request. / راجع الطلب الحالي.', status=status)


async def listing(request, organization_id, actor):
    async with request.app.state.pool.acquire(timeout=2) as connection:
        return {'viewer_id': actor,
                'offers': await cases.business_offers(connection, organization_id, quotes.CAPABILITY),
                'items': await quotes.business_requests(connection, cases, organization_id, clock())}


@business.get('')
async def requests(request: Request, organization_id: UUID = Query()):
    actor = await identity.staff(request, organization_id, 'business.records.read', 'business.jobs.write')
    return await listing(request, organization_id, actor)


@business.post('/{subject_id}/quote')
async def quote(request: Request, subject_id: UUID, body: QuoteBody, organization_id: UUID = Query()):
    actor = await identity.staff(request, organization_id, 'business.jobs.write')
    try:
        await quotes.propose(request.app.state.pool, cases, organization_id, subject_id, actor, body.quote_id,
                             body.request_revision, body.model_dump(exclude={'quote_id', 'request_revision'}), clock)
    except Denied as error:
        raise refusal(error) from None
    return await listing(request, organization_id, actor)


@business.post('/{subject_id}/approval')
async def approval(request: Request, subject_id: UUID, body: Approval, organization_id: UUID = Query()):
    actor = await identity.staff(request, organization_id, 'business.jobs.write')
    try:
        await quotes.approve(request.app.state.pool, cases, organization_id, subject_id, actor, body.quote_id, clock)
    except Denied as error:
        raise refusal(error) from None
    return await listing(request, organization_id, actor)


router.include_router(business)
