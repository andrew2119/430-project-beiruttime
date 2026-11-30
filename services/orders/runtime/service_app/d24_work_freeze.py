"""Durable two-phase D24 acceptance and acknowledgement of the work freeze."""

import asyncio
import json
from base64 import b64encode
from datetime import timedelta
from hashlib import sha256

from asyncpg import LockNotAvailableError
from bt_bulkheads import Unavailable
from bt_runtime.app.db import unit_of_work
from pydantic import BaseModel, ConfigDict, Field, StrictInt
from pydantic_core import to_jsonable_python

from .authority_transport import Reply
from .orders_kernel import decoded, lock_order

FREEZE = '/internal/v1/d24-job-work-freeze-fences'
OUTCOME = '/internal/v1/d24-job-work-freeze-outcomes'


class WorkRevision(BaseModel):
    model_config = ConfigDict(extra='forbid')
    work_revision: StrictInt = Field(ge=0,lt=2**63)


async def scope(tx,order,command):
    if order['order_kind']=='sale':
        return None
    row = await tx.fetchrow('''SELECT j.id,b.binding,r.receipt FROM l21_brand_jobs j
        JOIN l13_job_bindings b ON b.order_id=j.order_id
        JOIN l21_brand_job_operations r ON r.job_id=j.id AND r.operation_id=j.binding->>'operation_id'
        WHERE j.order_id=$1''', order['id'])
    if row is None:
        if await tx.fetchval('SELECT 1 FROM l21_brand_jobs WHERE order_id=$1',order['id']):
            raise ConnectionError('d24_job_freeze_scope_unavailable')
        return None
    receipt, allocation = decoded(row['receipt']),decoded(row['binding'])
    if (not isinstance(receipt,dict) or not isinstance(allocation,dict)
            or receipt.get('state')!='authorized' or receipt.get('job_id')!=str(row['id'])
            or allocation.get('order_id')!=str(order['id']) or allocation.get('organization_id')!=str(order['organization_id'])):
        raise ConnectionError('d24_job_freeze_scope_unavailable')
    return {'allocation':allocation,'job_id':str(row['id']),'job_receipt':receipt,
        'cancellation_operation_id':str(command.operation_id),'rule':'D24','order_revision':order['revision']}


async def cutoff_at(tx):
    return await tx.fetchval("SELECT clock_timestamp()+interval '4 seconds'")


async def active_attempt(tx,order_id):
    return await tx.fetchrow('''SELECT * FROM l24_d24_work_freeze_outbox WHERE order_id=$1
        AND (state<>'aborted' OR NOT acknowledged)''', order_id)


async def prepare(tx,order,command,binding):
    """Record the exact bytes before the peer can see them. Caller holds the order lock."""
    # A retired attempt no longer owns the order slot, but still owns its operation identity.
    await tx.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',f'd24-freeze-operation:{command.operation_id}')
    original = command.model_dump(mode='json')
    row = await tx.fetchrow('''SELECT * FROM l24_d24_work_freeze_outbox WHERE operation_id=$1
        ORDER BY attempt_no DESC LIMIT 1''',command.operation_id)
    if row is not None and (row['order_id']!=order['id'] or decoded(row['command'])!=original
                            or decoded(row['binding'])!=binding):
        raise PermissionError('d24_job_freeze_binding_changed')
    active = await active_attempt(tx,order['id'])
    if active is not None:
        if active['operation_id']!=command.operation_id:
            raise PermissionError('d24_job_freeze_binding_changed')
        return
    last = await tx.fetchrow('''SELECT operation_id,binding,peer_superseded FROM l24_d24_work_freeze_outbox
        WHERE order_id=$1 ORDER BY attempt_no DESC LIMIT 1''',order['id'])
    if (last is not None and last['peer_superseded'] and last['operation_id']!=command.operation_id
            and decoded(last['binding'])['order_revision']==order['revision']):
        raise PermissionError('d24_job_freeze_rearm_same_operation')
    cutoff = await cutoff_at(tx)
    raw = json.dumps({'schema_version':1,'hold_until':cutoff.isoformat(),'binding':binding},
        sort_keys=True,separators=(',',':')).encode()
    await tx.execute('''INSERT INTO l24_d24_work_freeze_outbox(order_id,operation_id,organization_id,job_id,command,
         binding,raw,binding_hash,held_until) VALUES($1,$2,$3,$4::text::uuid,$5::jsonb,$6::jsonb,$7,$8,$9)''',
        order['id'],command.operation_id,order['organization_id'],binding['job_id'],command.model_dump_json(),
        json.dumps(binding),raw,sha256(raw).hexdigest(),cutoff)


def conflict_reason(response):
    if response.status_code!=409:
        return None
    if not response.content and response.headers.get('Retry-After'):
        return 'retry'
    if len(response.content)>128:
        return None
    try:
        body = json.loads(response.content,object_pairs_hook=tuple)
    except (ValueError,UnicodeError):
        return None
    for reason in ('d24_freeze_binding_conflict','d24_freeze_superseded'):
        if body == (('reason',reason),):
            return reason
    return None


def transport_for(app):
    transport = getattr(getattr(app,'service_job_authority',None),'transport',None)
    if transport is None:
        raise ConnectionError('d24_job_freeze_unavailable')
    return transport


async def acquire(tx,order,command,app):
    """Acquire under the same local order lock used to commit the cancellation."""
    row = await active_attempt(tx,order['id'])
    if (row is None or row['operation_id']!=command.operation_id or row['state']!='prepared' or row['peer_superseded']
            or decoded(row['command'])!=command.model_dump(mode='json')
            or decoded(row['binding'])!=await scope(tx,order,command)
            or await tx.fetchval('SELECT clock_timestamp()')>=row['held_until']):
        raise ConnectionError('d24_job_freeze_unavailable')
    transport = transport_for(app)
    response = await transport.client('service-operations').request('POST',FREEZE,
        headers=transport.headers('service-operations') | {'Content-Type':'application/json'},content=row['raw'])
    if isinstance(response,Unavailable):
        raise ConnectionError('d24_job_freeze_unavailable')
    if response.status_code!=200:
        reason = conflict_reason(response)
        if reason=='d24_freeze_superseded':
            # Keep the dead hash; require the exact abort acknowledgement, never infer local noncommit from a peer answer.
            await tx.execute('''UPDATE l24_d24_work_freeze_outbox SET peer_superseded=true
                WHERE binding_hash=$1 AND state='prepared' ''',row['binding_hash'])
            return None
        if reason in ('retry','d24_freeze_binding_conflict'):
            return None
        raise ConnectionError('d24_job_freeze_unavailable')
    try:
        receipt = Reply.model_validate_json(response.content)
        revision = WorkRevision.model_validate(receipt.result).work_revision
    except ValueError:
        raise ConnectionError('d24_job_freeze_unconfirmed') from None
    if (receipt.binding_hash!=row['binding_hash'] or receipt.held_until.utcoffset()!=timedelta(0)
            or receipt.held_until<row['held_until'] or await tx.fetchval('SELECT clock_timestamp()')>=row['held_until']):
        raise ConnectionError('d24_job_freeze_unconfirmed')
    return row['binding_hash'],revision


async def recorded(tx,order_id,operation_id,proof):
    digest,revision = proof
    updated = await tx.fetchval('''UPDATE l24_d24_work_freeze_outbox SET state='recorded',work_revision=$4,
        next_attempt_at=clock_timestamp() WHERE order_id=$1 AND operation_id=$2 AND binding_hash=$3
        AND state='prepared' AND NOT peer_superseded AND clock_timestamp()<held_until RETURNING order_id''',order_id,operation_id,digest,revision)
    if updated is None:
        raise ConnectionError('d24_job_freeze_expired')


async def ready(tx,order_id,operation_id):
    return await tx.fetchval('''SELECT 1 FROM l24_d24_work_freeze_outbox
        WHERE order_id=$1 AND operation_id=$2 AND state='recorded' AND acknowledged''',order_id,operation_id) is not None


async def classify_outcome(tx,order_id,digest):
    # Serialize with both prepare and commit. A timeout or lost response is not itself non-commit.
    await lock_order(tx,order_id)
    row = await tx.fetchrow('SELECT * FROM l24_d24_work_freeze_outbox WHERE order_id=$1 AND binding_hash=$2',order_id,digest)
    if row is None or row['acknowledged'] or row['next_attempt_at']>await tx.fetchval('SELECT clock_timestamp()'):
        return None
    if row['state']=='prepared':
        if row['held_until']>await tx.fetchval('SELECT clock_timestamp()'):
            return None
        if await tx.fetchval('SELECT 1 FROM l24_d24_requests WHERE order_id=$1 AND operation_id=$2',order_id,row['operation_id']):
            # Never declare an abort if the original native request exists, or starve unrelated outcomes.
            await tx.execute("UPDATE l24_d24_work_freeze_outbox SET next_attempt_at=clock_timestamp()+interval '2 seconds' "
                             "WHERE binding_hash=$1",digest)
            return None
        row = await tx.fetchrow("UPDATE l24_d24_work_freeze_outbox SET state='aborted' WHERE binding_hash=$1 RETURNING *",digest)
    await tx.execute("UPDATE l24_d24_work_freeze_outbox SET next_attempt_at=clock_timestamp()+interval '2 seconds' WHERE binding_hash=$1",digest)
    return row


async def deliver_one(pool,transport):
    async with unit_of_work(pool) as tx:
        candidate = await tx.fetchrow('''SELECT order_id,binding_hash FROM l24_d24_work_freeze_outbox
            WHERE NOT acknowledged AND next_attempt_at<=clock_timestamp() AND (state<>'prepared' OR held_until<=clock_timestamp())
            ORDER BY next_attempt_at,order_id LIMIT 1''')
        row = await classify_outcome(tx,candidate['order_id'],candidate['binding_hash']) if candidate is not None else None
    if row is None:
        return
    binding = {'organization_id':row['organization_id'],'job_id':row['job_id'],'cancellation_operation_id':row['operation_id'],
               'binding_hash':row['binding_hash'],'outcome':row['state']}
    if row['state']=='aborted':
        if sha256(row['raw']).hexdigest()!=row['binding_hash']:
            return
        binding['fence_request'] = b64encode(row['raw']).decode('ascii')
    try:
        reply = await transport.client('service-operations').request('POST',OUTCOME,
            headers=transport.headers('service-operations'),json=to_jsonable_python(binding))
    except (ConnectionError,TimeoutError,PermissionError):
        return
    if isinstance(reply,Unavailable):
        return
    # Retry and conflict both retain the exact attempt. Neither acknowledges it nor unlocks rearm.
    if conflict_reason(reply) in ('retry','d24_freeze_binding_conflict') or reply.status_code!=200:
        return
    revision = acknowledgement(reply,row)
    if revision is False:
        return
    async with unit_of_work(pool) as tx:
        await lock_order(tx,row['order_id'])
        await tx.execute('''UPDATE l24_d24_work_freeze_outbox SET acknowledged=true,outcome_work_revision=$5
            WHERE order_id=$1 AND operation_id=$2 AND binding_hash=$3 AND state=$4 AND NOT acknowledged''',
            row['order_id'],row['operation_id'],row['binding_hash'],row['state'],revision)


def acknowledgement(reply,row):
    if len(reply.content)>128:
        return False
    try:
        pairs = json.loads(reply.content,object_pairs_hook=tuple)
        if not isinstance(pairs,tuple) or len(pairs)!=2:
            return False
        body = dict(pairs)
    except (ValueError,TypeError,UnicodeError):
        return False
    if set(body)!={'acknowledged','work_revision'} or body['acknowledged'] is not True:
        return False
    revision = body['work_revision']
    if revision is None and row['state']=='aborted':
        return None
    if type(revision) is not int or not 0<=revision<2**63:
        return False
    if row['state']=='recorded' and revision!=row['work_revision']:
        return False
    return revision


async def relay(app,stop):
    while not stop.is_set():
        try:
            transport = transport_for(app.state)
            await deliver_one(app.state.pool,transport)
        except (ConnectionError,TimeoutError,LockNotAvailableError):
            pass
        try:
            await asyncio.wait_for(stop.wait(),timeout=1)
        except TimeoutError:
            pass
