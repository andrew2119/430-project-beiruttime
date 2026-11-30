"""A customer's own finished care job: when it passed its check, who did it, and the parts it used.

Read only. Orders says whether the job is theirs, every time, and the work record says whether it is finished.
The business's notes, readings and staff are never part of the answer."""
import asyncio
import json
import os
from uuid import UUID
import asyncpg
from fastapi import APIRouter, Depends, HTTPException, Request
from bt_bulkheads import DependencyClient, Unavailable
from bt_contracts_core.errors import PublicError
from bt_runtime.principal import CurrentPrincipal

# More recorded steps than this on one job is not a history this page can answer truthfully.
STEPS = 500
MESSAGES = {
    'denied': (403, 'This job is not available to you.'),
    'unavailable': (503, 'This job could not be read right now. Try again.'),
}
JOBS = ('service_job', 'customization_job')


def refused(code):
    status, message = MESSAGES[code]
    return PublicError(code, message, status=status)


def address(service):
    name = service.upper()
    return os.getenv(f'{name}_API_URL') or os.getenv(f'BT_{name}_URL') or f'http://{service}:8000'


def clients(app):
    if not hasattr(app.state, 'l20_history_clients'):
        app.state.l20_history_clients = {
            'identity': DependencyClient('identity', address('identity'), timeout=1.2, concurrency=8),
            # Orders answers within its own two-second deadline, so the call is allowed exactly that long.
            'orders': DependencyClient('orders', address('orders'), timeout=2, concurrency=8),
        }
    return app.state.l20_history_clients


async def run(app, stop):
    # No worker loop: the connections to the other services close with the application.
    try:
        await stop.wait()
    finally:
        for client in clients(app).values():
            await client.aclose()


class Customer:
    """The signed-in person acting for themselves."""

    def __init__(self, request):
        scheme, _, token = request.headers.get('Authorization', '').partition(' ')
        if scheme.lower() != 'bearer' or not token or len(token) > 8192:
            raise HTTPException(401)
        self.clients = clients(request.app)
        self.headers = {'Authorization': 'Bearer ' + token, 'X-Request-ID': request.state.request_id}

    async def ask(self, service, path):
        response = await self.clients[service].request('GET', path, headers=self.headers)
        if isinstance(response, Unavailable):
            raise refused('unavailable')
        if response.status_code == 401:
            raise HTTPException(401)
        if response.status_code in (403, 404):
            raise refused('denied')
        if response.status_code != 200:
            raise refused('unavailable')
        return response

    async def job(self, job):
        """The business and watch of this person's own care job, as Orders holds them."""
        identity = await self.ask('identity', '/internal/v1/principal')
        try:
            person = CurrentPrincipal.model_validate(identity.json()).actor
        except ValueError:
            raise refused('unavailable') from None
        order = await self.ask('orders', f'/v1/orders/{job}')
        try:
            fact = order.json()['order']
            theirs = UUID(fact['id']) == job and UUID(fact['buyer_id']) == person.subject_id
            care = fact['order_kind'] in JOBS
            binding = (UUID(fact['organization_id']), UUID(fact['watch_id'])) if theirs and care else None
        except (ValueError, TypeError, KeyError, AttributeError):
            raise refused('unavailable') from None
        if person.organization_id is not None or binding is None:
            raise refused('denied')
        return binding

    async def business_name(self, organization):
        """The business's public name, or None when its public record cannot be read."""
        response = await self.clients['identity'].request(
            'GET', f'/v1/businesses/{organization}', headers={'X-Request-ID': self.headers['X-Request-ID']})
        if isinstance(response, Unavailable) or response.status_code != 200:
            return None
        try:
            name = response.json()['public_name']
        except (ValueError, TypeError, KeyError):
            return None
        return name.strip() or None if isinstance(name, str) else None


async def finished(pool, job, organization, watch):
    """The check the job finished on and the parts recorded for it, or None while the work is still open."""
    values = (job, organization, watch)
    async with pool.acquire(timeout=2) as conn:
        # One snapshot, so a step recorded during the read cannot slip past the check it follows.
        async with conn.transaction(isolation='repeatable_read', readonly=True):
            check = await conn.fetchrow('''SELECT passed,after_seq,quote_id,created_at FROM l19_authorized_work_checks
                WHERE subject_id=$1 AND organization_id=$2 AND watch_id=$3 ORDER BY seq DESC LIMIT 1''', *values)
            if check is None or not check['passed']:
                return None
            if await conn.fetchval('SELECT paused FROM l19_authorized_work_jobs WHERE subject_id=$1', job):
                return None
            steps = await conn.fetch('''SELECT seq,body FROM l19_authorized_work_operations
                WHERE subject_id=$1 AND organization_id=$2 AND watch_id=$3 AND kind='progress'
                ORDER BY seq LIMIT $4''', *values, STEPS + 1)
    if len(steps) > STEPS:
        raise refused('unavailable')
    if any(step['seq'] > check['after_seq'] for step in steps):
        return None
    parts = [{name: part[name] for name in ('reference', 'quantity', 'disposition')}
             for step in steps for part in json.loads(step['body'])['parts']]
    return {'checked_at': check['created_at'].isoformat(), 'quote_id': str(check['quote_id']), 'parts': parts}


router = APIRouter(prefix='/v1/history', tags=['service history'])


async def current_customer(request: Request):
    return Customer(request)


@router.get('/mine/{job}')
async def mine(job: UUID, request: Request, customer=Depends(current_customer)):
    organization, watch = await customer.job(job)
    try:
        async with asyncio.timeout(3):
            record = await finished(request.app.state.pool, job, organization, watch)
    except (asyncpg.exceptions.QueryCanceledError, asyncpg.exceptions.LockNotAvailableError, TimeoutError, OSError):
        raise refused('unavailable') from None
    if record is not None:
        record['business_name'] = await customer.business_name(organization)
    return {'job_id': str(job), 'finished': record}
