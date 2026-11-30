"""An assessment receipt is the repair's physical origin, not a second handoff."""

from uuid import UUID


async def carried_custody(tx, order_id, watch_id, watch_revision):
    row = await tx.fetchrow('''SELECT t.assessment_order_id,t.assessment_receipt_id,t.custodian_id,
        t.assessment_watch_revision,t.assessment_incident_revision,t.repair_watch_revision,r.received_at,r.receipt_revision
        FROM l24_assessment_repair_transitions t
        JOIN l24_maintenance_assessment_receipts r ON r.receipt_id=t.assessment_receipt_id
           AND r.order_id=t.assessment_order_id AND r.received_by=t.custodian_id
        JOIN l08_orders a ON a.id=t.assessment_order_id AND a.commitment_successor_id=t.repair_order_id
        JOIN l08_watches w ON w.id=a.watch_id
        WHERE t.repair_order_id=$1 AND w.id=$2
          AND r.watch_revision=t.assessment_watch_revision AND r.incident_revision=t.assessment_incident_revision
          AND NOT EXISTS(SELECT 1 FROM l24_assessment_handoffs h WHERE h.order_id=t.assessment_order_id)''',
        UUID(str(order_id)), UUID(str(watch_id)))
    if row is None:
        return None
    if row['repair_watch_revision'] != watch_revision:
        raise ConnectionError('carried_custody_generation_changed')
    return {key: str(row[key]) if isinstance(row[key], UUID) else row[key] for key in (
        'assessment_order_id','assessment_receipt_id','custodian_id','assessment_watch_revision',
        'assessment_incident_revision','repair_watch_revision','receipt_revision',
    )} | {'received_at': row['received_at'].isoformat()}


def initial_state(facts):
    repair = facts.carried_custody
    customization = getattr(facts,'customization_custody',None)
    physical = repair or customization
    if physical is None:
        return None
    already_received = repair is not None or physical.get('kind')=='outside_intake'
    return {'state':'job_received' if already_received else 'awaiting_prerequisites','route':'job','revision':0,
            'custodian':physical['custodian_id'],
            'buyer_received_at': None, 'dispute_deadline': None, 'window_hours': None, 'expert_receipt_id': None,
            'held':False,'incident_revision':repair['assessment_incident_revision'] if repair else 0,
            'receipt_id':None,'job_intake_receipt_id':None,'last_receipt_at':physical.get('received_at'),
            'watch_id': facts.watch_id, 'watch_revision': facts.watch_revision, 'quote_id': facts.quote_id,
            'quote_revision': facts.quote_revision, 'policy_revision': facts.policy_revision,
            ('carried_custody' if repair else 'customization_custody'):physical}
