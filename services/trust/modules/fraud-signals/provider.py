"""The reviewer's authority is a moderation case they hold on the listing being checked."""
import asyncio
import os
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from uuid import UUID
import asyncpg
from bt_bulkheads import DependencyClient, Unavailable
from bt_contracts_core.errors import PublicError
from bt_runtime.principal import current_principal
from .core import Rejected

SERVICES = ('identity', 'catalog', 'auction')


def clients(app):
    if not hasattr(app.state, 'fraud_signal_clients'):
        app.state.fraud_signal_clients = {name: DependencyClient(
            name, os.getenv('BT_' + name.upper() + '_URL', 'http://' + name + ':8000'),
            timeout=1.5, concurrency=4) for name in SERVICES}
    return app.state.fraud_signal_clients


def case_id(request):
    value = request.path_params.get('case_id') or request.query_params.get('case')
    try:
        return UUID(str(value))
    except ValueError:
        raise Rejected('invalid') from None


async def facts(client, path, headers, **params):
    result = await client.request('GET', path, headers=headers, params=params or None)
    if isinstance(result, Unavailable):
        raise Rejected('unavailable')
    if result.status_code in (401, 403, 404):
        raise Rejected('denied')
    if result.status_code == 422:
        raise Rejected('invalid')
    if result.status_code != 200:
        raise Rejected('unavailable')
    return result.json()


class CaseProvider:
    @asynccontextmanager
    async def current(self, request, body):
        authorization = request.headers.get('authorization', '')
        scheme, _, token = authorization.partition(' ')
        if scheme.lower() != 'bearer' or not token or len(token) > 8192:
            raise Rejected('denied')
        upstream = clients(request.app)
        try:
            person = await current_principal(upstream['identity'], token, request.state.request_id)
        except PublicError:
            raise Rejected('denied') from None
        if isinstance(person, Unavailable):
            raise Rejected('unavailable')
        if 'moderation.review' not in person.permissions:
            raise Rejected('denied')
        selected = case_id(request)
        actor = str(person.actor.subject_id)
        headers = {'Authorization': authorization, 'X-Request-ID': request.state.request_id}
        try:
            async with request.app.state.pool.acquire(timeout=2) as tx, tx.transaction():
                # Held until the receipt commits, so a released case cannot be written against.
                case = await tx.fetchrow('SELECT * FROM moderation_cases WHERE id=$1 FOR UPDATE', selected)
                # One answer for missing, unassigned and wrong kind: none reveals the case.
                if (case is None or case['target_kind'] != 'listing' or str(case['assigned_to']) != actor
                        or case['status'] not in ('assigned', 'appealed')):
                    raise Rejected('denied')
                listing = await facts(upstream['catalog'],
                                      f"/internal/v1/fraud-facts/listings/{case['target_id']}", headers)
                seller = listing['seller_id']
                activity = await facts(upstream['auction'], '/internal/v1/fraud-facts/bids', headers,
                                       seller_id=seller, watch_id=listing['watch_id'])
                subject = str(case['subject_id'])
                organization = listing['organization_id'] or seller
                revision = await tx.fetchval(
                    'SELECT revision FROM fraud_signal_subjects WHERE organization=$1 AND subject=$2 AND watch=$3',
                    organization, subject, listing['watch_id']) or 0
                parties = {seller, subject, str(case['reporter_id']),
                           *(bid['bidder_id'] for bid in activity['bids'])}
                yield {'context': {
                    'tx': tx, 'actor_id': actor, 'organization_id': organization, 'subject_id': subject,
                    'watch_id': listing['watch_id'], 'seller_id': seller, 'parties': sorted(parties),
                    'assigned': True, 'permitted': True, 'source_revision': listing['revision'],
                    'record_revision': revision,
                    'valid_until': datetime.now(timezone.utc) + timedelta(seconds=5),
                }, 'photos': listing['photos'], 'bids': activity['bids']}
        except (asyncpg.PostgresError, asyncpg.InterfaceError):
            raise ConnectionError('Reviewer records are unavailable') from None


async def run(app, stop):
    try:
        await stop.wait()
    finally:
        owned = getattr(app.state, 'fraud_signal_clients', {})
        await asyncio.gather(*(client.aclose() for client in owned.values()))
