"""Local Orders custody and hold facts for service-work authority."""

from uuid import UUID

from .carried_custody import carried_custody
from .customization_return import current_return as customization_return
from .custody_receipts import journal_source_id, operation
from .orders_kernel import decoded


async def active_hold(tx, order_id):
    # Optional modules may be absent. Once installed, a hold cannot be inferred clear from a source response.
    if await tx.fetchval("SELECT to_regclass('public.l24_service_work_holds') IS NOT NULL"):
        return await tx.fetchval('''SELECT EXISTS(SELECT 1 FROM l24_service_work_holds h
            WHERE order_id=$1 AND NOT EXISTS(SELECT 1 FROM l24_service_work_hold_resolutions r
                 WHERE r.hold_operation_id=h.operation_id AND r.delivered))''', order_id)
    return False


async def job_intake(tx, order, *, incident_access=False, after_handback=False):
    current = decoded(await tx.fetchval('SELECT body FROM l24_custody_records WHERE order_id=$1', str(order['id'])))
    returned = (after_handback and current is not None and current.get('state')=='received'
                and current.get('held') is False and current.get('buyer_received_at') is not None)
    if order.get('order_kind') == 'service_job' and (not current or current.get('carried_custody')):
        carried = await tx.fetchrow('''SELECT w.id,w.revision,j.id AS job_id,j.assignee_id,j.quote_revision,
            b.binding->>'policy_revision' AS policy_revision
            FROM l08_watches w JOIN l21_brand_jobs j ON j.order_id=$1 AND j.watch_id=w.id
            JOIN l13_job_bindings b ON b.order_id=j.order_id
            WHERE w.id=$2 AND w.source_id=$1 AND w.status='reserved' ''', order['id'], order['watch_id'])
        if carried is not None:
            origin = await carried_custody(tx, order['id'], carried['id'], carried['revision'])
            if (origin and carried['assignee_id'] == origin['custodian_id'] and
                    (not current or returned and current.get('from_actor')==origin['custodian_id']
                     or current.get('custodian') == origin['custodian_id'] and (
                     current.get('state') == 'job_received' and current.get('held') is False or incident_access
                     and current.get('pre_incident_state') == 'job_received' and current.get('held') is True))):
                return {'assessment_origin': origin, 'receipt_id': origin['assessment_receipt_id'],
                        'receipt_source_id': origin['assessment_receipt_id'], 'revision': origin['receipt_revision'],
                        'job_id': str(carried['job_id']), 'watch_id': str(carried['id']), 'watch_revision': carried['revision'],
                        'quote_revision': carried['quote_revision'], 'policy_revision': int(carried['policy_revision']),
                        'last_receipt_at': origin['received_at']}
    if order.get('order_kind')=='customization_job' and (not current or current.get('customization_custody')):
        bound = await customization_return(tx,order['id'])
        if bound is None:
            return None
        terms, origin = bound
        custodian = origin['custodian_id']
        in_brand_custody = (not current or current.get('customization_custody')==origin and (
            returned and current.get('from_actor')==custodian or current.get('custodian')==custodian and (
                current.get('state')=='job_received' and current.get('held') is False or incident_access
                and current.get('pre_incident_state')=='job_received' and current.get('held') is True)))
        if origin['kind']=='outside_intake' and in_brand_custody:
            job = await tx.fetchval('''SELECT id FROM l21_brand_jobs WHERE order_id=$1 AND watch_id=$2
                AND quote_id=$3 AND quote_revision=$4''', order['id'],order['watch_id'],order['quote_id'],terms['quote_revision'])
            if job is not None:
                return {'customization_origin':origin,'receipt_id':origin['receipt_id'],'receipt_source_id':origin['receipt_id'],
                    'revision':origin['receipt_revision'],'job_id':str(job),'watch_id':str(order['watch_id']),
                    'watch_revision':terms['execution_watch_revision'],'quote_revision':terms['quote_revision'],
                    'policy_revision':terms['policy_revision'],'last_receipt_at':origin['received_at']}
    if not current:
        return None
    in_custody = current.get('state') == 'job_received' and current.get('held') is False
    investigating = (incident_access and current.get('state') == 'investigation' and current.get('held') is True
                     and current.get('pre_incident_state') == 'job_received')
    if not (in_custody or investigating or returned):
        return None
    original = await operation(tx, order['id'], current.get('job_intake_receipt_id'), require_origin=True)
    if (not original or original.get('state') != 'job_received' or original.get('held')
            or original.get('receipt_id') != current.get('job_intake_receipt_id')
            or original.get('custodian') != current.get('from_actor' if returned else 'custodian')
            or original.get('watch_id') != str(order['watch_id'])
            or original.get('quote_id') != str(order['quote_id'])
            or original.get('watch_revision') != current.get('watch_revision')
            or not original.get('last_receipt_at')):
        return None
    return original


def intake_projection(order, receipt):
    if receipt.get('assessment_origin'):
        receipt_id = receipt['assessment_origin']['assessment_receipt_id']
    elif receipt.get('customization_origin'):
        receipt_id = receipt['customization_origin']['receipt_id']
    else:
        receipt_id = str(journal_source_id(order['id'], receipt['receipt_id']))
    return {'id': receipt_id, 'order_id': str(order['id']),
            'organization_id': str(order['organization_id']), 'revision': receipt['revision'],
            'received_at': receipt['last_receipt_at'], 'valid': True}


async def intake_binding_for_receipt(tx, receipt_id: UUID):
    # Only native intake receipts are selected, not later commands retaining that receipt ID.
    native = await tx.fetchrow(
        '''SELECT r.order_id::uuid,(r.result::jsonb->>'job_id')::uuid AS job_id
           FROM l24_custody_operations r JOIN l24_custody_origins USING (operation_id)
           WHERE r.operation_id=r.result::jsonb->>'receipt_id'
             AND r.result::jsonb->>'state'='job_received'
             AND r.result::jsonb->>'receipt_source_id'=$1''',
        str(receipt_id),
    )
    if native is not None:
        return native
    return await tx.fetchrow('''SELECT t.order_id,j.id AS job_id FROM l24_customization_return_terms t
        JOIN l24_customization_confirmed_orders i ON i.order_id=t.order_id AND i.receipt_id=$1
        JOIN l21_brand_jobs j ON j.order_id=t.order_id
        WHERE t.anchor->>'kind'='outside_intake' AND t.anchor->>'receipt_id'=$1::uuid::text''',receipt_id)
