"""One business's jobs: open brand assessments, then technical intake requests, then accepted Orders work, paged newest first."""
import asyncio
import base64
import binascii
import json
from datetime import datetime
from uuid import UUID
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from bt_bulkheads import Unavailable
from bt_contracts_core.errors import AccessDenied
from bt_runtime.principal import require_scope
from .dependencies import PERMISSION, bearer, clients, scoped_principal

router = APIRouter(prefix='/v1/business-jobs', tags=['business jobs'])
CATALOG_PAGE = 50
CATALOG_SCANS = 3
INTAKE_START = {'k': 'intake', 'at': None, 'id': None}
WORK_PAGE = 50
# A work position is Orders' own cursor after the last job shown, so newer jobs never shift what comes next.
WORK_START = {'k': 'work', 'cursor': None}
PAYMENT = ('paid_held', 'pending', 'unpaid')


def encode(state):
    return base64.urlsafe_b64encode(json.dumps(state, separators=(',', ':')).encode()).decode().rstrip('=')


def orders_cursor(value):
    return isinstance(value, str) and 0 < len(value) <= 200


def decode(cursor):
    """A cursor is a position only: kind, then the last item seen in that kind's own order."""
    if cursor is None:
        return {'k': 'assessment', 'before': None}
    try:
        state = json.loads(base64.urlsafe_b64decode(cursor + '=' * (-len(cursor) % 4)))
        if state['k'] == 'assessment' and set(state) == {'k', 'before'}:
            return {'k': 'assessment', 'before': str(UUID(state['before']))}
        if state['k'] == 'intake' and set(state) == {'k', 'at', 'id'}:
            if state['at'] is None and state['id'] is None:
                return INTAKE_START
            return {'k': 'intake', 'at': datetime.fromisoformat(state['at']), 'id': UUID(state['id'])}
        if state['k'] == 'work' and set(state) == {'k', 'cursor'}:
            if state['cursor'] is None or orders_cursor(state['cursor']):
                return {'k': 'work', 'cursor': state['cursor']}
    except (ValueError, TypeError, KeyError, binascii.Error):
        pass
    raise HTTPException(422)


def allowed(principal, organization, permission):
    try:
        require_scope(principal, permission, organization)
        return True
    except AccessDenied:
        return False


async def intake_visible(request, principal, organization):
    """The same rule the intake records list applies: a records grant in this business and a current official provider."""
    legacy = any(grant.organization_id == organization and 'intake.read' in grant.permissions for grant in principal.organization_grants)
    if not allowed(principal, organization, 'intake.read' if legacy else 'business.records.read'):
        return False
    response = await clients(request.app)['service-operations'].request('GET', f'/v1/directory/providers/{organization}',
        headers={'Authorization': 'Bearer ' + bearer(request), 'X-Request-ID': request.state.request_id})
    if isinstance(response, Unavailable) or response.status_code not in (200, 401, 403, 404, 409):
        raise HTTPException(503)
    if response.status_code == 401:
        raise HTTPException(401)
    if response.status_code != 200:
        return False
    try:
        provider = response.json()
        return (UUID(str(provider['organization_id'])) == organization and provider['official'] is True
                and provider['active'] is True and provider['kind'] in ('brand', 'dealer'))
    except (ValueError, TypeError, KeyError):
        raise HTTPException(503) from None


def status(item, record):
    if record is None:
        return 'submitted'
    claimant, assessor = record.get('claimant'), item.get('assessor_id')
    reassigned = claimant is not None and assessor is not None and claimant != assessor
    rebound = 'watch_id' in item and 'watch_id' in record and record['watch_id'] != item['watch_id']
    if reassigned or rebound or record.get('request_revision', item['revision']) != item['revision']:
        return 'revised'
    return record['state']


async def catalog_page(request, organization, before):
    params = {'organization_id': str(organization), 'limit': CATALOG_PAGE, **({'before': before} if before else {})}
    response = await clients(request.app)['catalog'].request('GET', '/v2/customization-requests', params=params,
        headers={'Authorization': 'Bearer ' + bearer(request), 'X-Request-ID': request.state.request_id})
    if isinstance(response, Unavailable):
        raise HTTPException(503)
    if response.status_code == 401:
        raise HTTPException(401)
    if response.status_code == 403:
        return None
    if response.status_code == 422:
        raise HTTPException(422)
    if response.status_code != 200:
        raise HTTPException(503)
    try:
        page = response.json()
        items = [{'id': str(UUID(item['id'])), 'revision': item['revision'], 'created_at': item['created_at'],
                  'assessor_id': item.get('assessor_id'),
                  **({'watch_id': item['bound_watch_id']} if 'bound_watch_id' in item else {})}
                 for item in page['items']]
        following = page['next_cursor']
        return items, str(UUID(following)) if following is not None else None
    except (ValueError, TypeError, KeyError):
        raise HTTPException(503) from None


async def assessments(request, organization, before, wanted):
    """Open assessments in Catalog's order (newest first), over a bounded number of Catalog pages.

    A feasible assessed request stays listed so staff can still open it to send its brand quote.
    Pricing keeps one open quote per request, so opening it again after sending never makes a second.

    Answers None when Catalog refuses this business, else (items, next position or None once every request was seen)."""
    found = []
    for _ in range(CATALOG_SCANS):
        page = await catalog_page(request, organization, before)
        if page is None:
            return None
        items, following = page
        async with request.app.state.pool.acquire(timeout=2) as conn:
            rows = await conn.fetch('SELECT subject_id,body FROM l17_assessment_records WHERE organization_id=$1 AND subject_id=ANY($2::text[])',
                                    str(organization), [item['id'] for item in items])
        records = {row['subject_id']: json.loads(row['body']) for row in rows}
        for index, item in enumerate(items):
            before = item['id']
            record = records.get(item['id'])
            state = status(item, record)
            # Only an assessment with no quote to send leaves the list.
            if state == 'assessed' and record.get('feasibility') != 'feasible':
                continue
            found.append({'kind': 'assessment', 'id': item['id'], 'reference': item['id'], 'status': state, 'date': item['created_at']})
            if len(found) == wanted:
                more = index + 1 < len(items) or following is not None
                return found, {'k': 'assessment', 'before': before} if more else None
        if following is None:
            return found, None
    return found, {'k': 'assessment', 'before': before}


async def intakes(request, organization, position, wanted):
    async with request.app.state.pool.acquire(timeout=2) as conn:
        rows = await conn.fetch('''SELECT id,order_id,state,created_at FROM technical_intakes
            WHERE organization_id=$1 AND ($2::timestamptz IS NULL OR (created_at,id)<($2,$3::uuid))
            ORDER BY created_at DESC,id DESC LIMIT $4''', organization, position['at'], position['id'], wanted + 1)
    items = [{'kind': 'intake', 'id': str(row['id']), 'reference': str(row['order_id']), 'status': row['state'],
              'date': row['created_at'].isoformat()} for row in rows[:wanted]]
    following = {'k': 'intake', 'at': rows[wanted - 1]['created_at'].isoformat(), 'id': str(rows[wanted - 1]['id'])} if len(rows) > wanted else None
    return items, following


def work_status(item):
    if item['held']:
        # A withdrawn consent is its own reason; every other hold keeps the incident wording.
        return 'work_held_consent' if item.get('hold_kind') == 'consent_withdrawn' else 'work_held'
    if not item['custody']:
        return 'work_awaiting_custody'
    return 'work_authorized' if item['payment_state'] == 'paid_held' else 'work_awaiting_payment'


async def paused_work(request, organization, subjects):
    """Jobs already paused by their work records, including a hold Orders has not yet confirmed."""
    if not subjects:
        return set()
    async with request.app.state.pool.acquire(timeout=2) as conn:
        rows = await conn.fetch('''SELECT subject_id FROM l19_authorized_work_jobs
            WHERE organization_id=$1 AND paused AND subject_id=ANY($2::uuid[])''', organization, subjects)
    return {str(row['subject_id']) for row in rows}


async def work_page(request, organization, cursor):
    """One page of this business's accepted Orders jobs, or None when Orders refuses this member in this business.

    Answers each job with the position after it, then the position after the page."""
    params = {'organization_id': str(organization), 'limit': WORK_PAGE, **({'cursor': cursor} if cursor else {})}
    response = await clients(request.app)['orders'].request('GET', '/v1/work-authority/jobs', params=params,
        headers={'Authorization': 'Bearer ' + bearer(request), 'X-Request-ID': request.state.request_id})
    if isinstance(response, Unavailable):
        raise HTTPException(503)
    if response.status_code == 401:
        raise HTTPException(401)
    if response.status_code in (403, 404):
        return None
    if response.status_code == 422:
        raise HTTPException(422)
    if response.status_code != 200:
        raise HTTPException(503)
    try:
        page = response.json()
        listed = []
        for item in page['items']:
            # A lapsed job is not work waiting on this desk.
            if item['payment_state'] in ('expired', 'expired_review'):
                continue
            date = datetime.fromisoformat(item['created_at'])
            if date.tzinfo is None or item['payment_state'] not in PAYMENT or not orders_cursor(item['cursor']) or \
                    not all(type(item[name]) is bool for name in ('custody', 'held')):
                raise ValueError('work item')
            listed.append((str(UUID(item['id'])), date.isoformat(), item))
        following = page['next_cursor']
        if following is not None and not orders_cursor(following):
            raise ValueError('work cursor')
    except (ValueError, TypeError, KeyError, AttributeError):
        raise HTTPException(503) from None
    paused = await paused_work(request, organization, [subject for subject, _, _ in listed])
    return [({'kind': 'work', 'id': subject, 'reference': subject, 'date': date,
              'status': work_status({**item, 'held': item['held'] or subject in paused})}, item['cursor'])
            for subject, date, item in listed], following


def work_items(page, wanted):
    """Up to `wanted` jobs from one Orders page, and the position that resumes after the last one shown."""
    listed, following = page
    chosen = listed[:wanted]
    if len(chosen) < len(listed):
        following = chosen[-1][1]
    return [job for job, _ in chosen], {'k': 'work', 'cursor': following} if following else None


@router.get('')
async def business_jobs(request: Request, p=Depends(scoped_principal), limit: int = Query(20, ge=1, le=50),
                        cursor: str | None = Query(None, max_length=400)):
    organization = p.actor.organization_id
    position = decode(cursor)
    may_assess = allowed(p, organization, PERMISSION)
    scanned = None
    # The Orders page is read alongside the other first calls: it decides whether work is visible on every page,
    # and it never lengthens the slowest path.
    work_start = position if position['k'] == 'work' else WORK_START
    if may_assess and position['k'] == 'assessment':
        intake_ok, scanned, work = await asyncio.gather(intake_visible(request, p, organization),
                                                        assessments(request, organization, position['before'], limit),
                                                        work_page(request, organization, work_start['cursor']))
        # Catalog decides whether this business is a current customization brand; a refusal hides the kind.
        may_assess = scanned is not None
    else:
        intake_ok, work = await asyncio.gather(intake_visible(request, p, organization),
                                               work_page(request, organization, work_start['cursor']))
    # Orders decides whether this member may see this business's accepted work; a refusal hides the kind.
    work_ok = work is not None
    kinds = [kind for kind, visible in (('assessment', may_assess), ('intake', intake_ok), ('work', work_ok)) if visible]
    if not kinds:
        raise HTTPException(403)
    items, following = scanned if scanned is not None else ([], None)
    if following is None and intake_ok and position['k'] != 'work':
        start = position if position['k'] == 'intake' else INTAKE_START
        if len(items) < limit:
            more, following = await intakes(request, organization, start, limit - len(items))
            items = items + more
        else:
            following = start
    if following is None and work_ok:
        if len(items) < limit:
            more, following = work_items(work, limit - len(items))
            items = items + more
        else:
            following = work_start
    return {'items': items, 'next_cursor': encode(following) if following else None, 'kinds': kinds}
