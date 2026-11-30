"""Live composition: the selected business's principal, Orders' current work authority and hold, and a job's customer."""
import os
from types import SimpleNamespace
from uuid import UUID
from fastapi import Depends, HTTPException, Request
from bt_bulkheads import DependencyClient, Unavailable
from bt_runtime.principal import CurrentPrincipal
from bt_contracts.service.authorized_work import v1
from .store import Refused, Rejected, Store

ORDERS_SECONDS = 2
# Orders' own refusal codes, in this module's words; any other refusal is a denial.
ORDERS_CODES = {'stale': 'stale', 'unpaid': 'unpaid', 'work_held': 'paused', 'custody_not_current': 'custody_not_current',
                'commitment_not_current': 'commitment_not_current'}


def address(name):
    """A deployment names a peer BT_<NAME>_URL or <NAME>_API_URL; unset means the local network name."""
    key = name.upper()
    return os.getenv(f'BT_{key}_URL') or os.getenv(f'{key}_API_URL') or f'http://{name}:8000'


class Malformed(Exception):
    """Orders answered with a shape this module cannot trust: report unavailable, never guess."""


def clients(app):
    if not hasattr(app.state, 'l19_clients'):
        app.state.l19_clients = {
            'identity': DependencyClient('identity', address('identity'),
                                         timeout=1.2, concurrency=4),
            # Orders answers within its own two-second deadline, so the call is allowed exactly that long.
            'orders': DependencyClient('orders', address('orders'),
                                       timeout=ORDERS_SECONDS, concurrency=8),
        }
    return app.state.l19_clients


async def run(app, stop):
    # No worker loop: a pending hold reconciles when the same operation is sent again.
    try:
        await stop.wait()
    finally:
        for client in clients(app).values():
            await client.aclose()


def bearer(request):
    scheme, _, token = request.headers.get('Authorization', '').partition(' ')
    if scheme.lower() != 'bearer' or not token or len(token) > 8192:
        raise HTTPException(401)
    return token


def selected_organization(request):
    selected = request.query_params.get('organization_id')
    if not selected:
        raise HTTPException(403)
    try:
        return UUID(selected)
    except ValueError:
        raise HTTPException(422) from None


async def scoped_principal(request: Request):
    """The caller's principal inside the one business chosen by organization_id, never across businesses."""
    token = bearer(request)
    selected = selected_organization(request)
    response = await clients(request.app)['identity'].request('GET', f'/internal/v1/principal?organization_id={selected}',
        headers={'Authorization': 'Bearer ' + token, 'X-Request-ID': request.state.request_id})
    if isinstance(response, Unavailable):
        raise HTTPException(503)
    if response.status_code in (401, 403):
        raise HTTPException(response.status_code)
    if response.status_code != 200:
        raise HTTPException(503)
    try:
        result = CurrentPrincipal.model_validate(response.json())
    except ValueError:
        raise HTTPException(503) from None
    if result.actor.organization_id != selected:
        raise HTTPException(403)
    return result


async def current_scope(p=Depends(scoped_principal)):
    return SimpleNamespace(actor_id=p.actor.subject_id, organization_id=p.actor.organization_id, principal=p)


class Customer:
    """The signed-in person acting for themselves. Orders says whether a job is theirs, every time."""

    def __init__(self, request):
        self.app = request.app
        self.headers = {'Authorization': 'Bearer ' + bearer(request), 'X-Request-ID': request.state.request_id}

    async def ask(self, service, path):
        response = await clients(self.app)[service].request('GET', path, headers=self.headers)
        if isinstance(response, Unavailable):
            raise Rejected('unavailable')
        if response.status_code == 401:
            raise HTTPException(401)
        if response.status_code in (403, 404):
            raise Rejected('denied')
        if response.status_code != 200:
            raise Rejected('unavailable')
        return response

    async def confirm(self, subject):
        identity = await self.ask('identity', '/internal/v1/principal')
        try:
            person = CurrentPrincipal.model_validate(identity.json()).actor
        except ValueError:
            raise Rejected('unavailable') from None
        order = await self.ask('orders', f'/v1/orders/{subject}')
        try:
            fact = order.json()['order']
            theirs = UUID(fact['id']) == subject and UUID(fact['buyer_id']) == person.subject_id
            job = fact['order_kind'] in ('service_job', 'customization_job')
        except (ValueError, TypeError, KeyError, AttributeError):
            raise Rejected('unavailable') from None
        if person.organization_id is not None or not theirs or not job:
            raise Rejected('denied')


async def current_customer(request: Request):
    return Customer(request)


def answer(response):
    """Orders' answer as data, its typed refusal, or an outage."""
    if isinstance(response, Unavailable):
        raise Malformed()
    if response.status_code == 200:
        body = response.json()
        if not isinstance(body, dict):
            raise Malformed()
        return body
    if response.status_code in (401, 403, 404):
        raise Refused('denied')
    if response.status_code == 422:
        try:
            if response.json()['error']['code'] == 'invalid_cursor':
                raise Refused('invalid_cursor')
        except (ValueError, TypeError, KeyError):
            pass
        raise Malformed()
    if response.status_code == 409:
        try:
            code = response.json()['error']['code']
        except (ValueError, TypeError, KeyError):
            raise Malformed() from None
        raise Refused(ORDERS_CODES.get(code, 'denied'))
    raise Malformed()


class OrdersProvider:
    """Every read and the hold go to Orders as the signed-in member, for the selected business only."""

    def __init__(self, request):
        self.request = request
        self.orders = clients(request.app)['orders']

    def headers(self):
        return {'Authorization': 'Bearer ' + bearer(self.request), 'X-Request-ID': self.request.state.request_id}

    async def read(self, subject, organization, **params):
        response = await self.orders.request('GET', f'/v1/work-authority/jobs/{UUID(str(subject))}',
            params={'organization_id': str(organization), **params}, headers=self.headers())
        return answer(response)

    async def context(self, subject, actor, organization, now):
        return await self.read(subject, organization, use='read')

    async def authorize(self, command, actor, organization, now):
        return await self.read(command.subject_id, organization, use='work', kind=command.kind)

    async def inspect(self, subject, actor, organization, now):
        return await self.read(subject, organization, use='work', kind='progress')

    async def hold(self, command):
        response = await self.orders.request('POST', f'/v1/work-authority/jobs/{command.subject_id}/holds',
            params={'organization_id': str(command.organization_id)},
            headers={**self.headers(), 'Content-Type': 'application/json'}, content=command.model_dump_json())
        return answer(response)

    async def jobs(self, organization, limit, cursor):
        params = {'organization_id': str(organization), 'limit': limit, **({'cursor': cursor} if cursor else {})}
        response = await self.orders.request('GET', '/v1/work-authority/jobs', params=params, headers=self.headers())
        return answer(response)


async def work_store(request: Request):
    return Store(request.app.state.pool, OrdersProvider(request), v1)
