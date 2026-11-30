"""Orders-retained physical return terms, separate from job quote economics."""

from typing import Annotated, Literal
from uuid import UUID

from bt_contracts_core.models import Contract
from pydantic import Field, StringConstraints

from .orders_kernel import decoded


class JobReturnTerms(Contract):
    mode: Literal['collect','deliver']
    address: Annotated[str, StringConstraints(strip_whitespace=True,min_length=3,max_length=1000)]
    recipient_id: UUID
    accepted_window_hours: Literal[168]


async def current_terms(tx, order_id):
    row = await tx.fetchrow('''SELECT d.*, a.buyer_id,a.organization_id,a.watch_id
        FROM l24_job_delivery_terms d JOIN l08_orders a ON a.id=d.assessment_order_id
        JOIN l08_orders o ON o.id=$1 AND (o.id=a.id OR (a.commitment_successor_id=o.id AND EXISTS (
            SELECT 1 FROM l24_assessment_repair_transitions t
            WHERE t.assessment_order_id=a.id AND t.repair_order_id=o.id)))
        WHERE (o.buyer_id,o.organization_id,o.watch_id)=(a.buyer_id,a.organization_id,a.watch_id)''',order_id)
    if row is None:
        return None
    terms = JobReturnTerms.model_validate(decoded(row['terms']))
    if terms.recipient_id != row['buyer_id']:
        raise PermissionError('job_delivery_recipient_changed')
    return {'assessment_order_id':str(row['assessment_order_id']),'operation_id':str(row['operation_id']),
            'source_revision':row['source_revision'],'watch_id':str(row['watch_id']),
            'organization_id':str(row['organization_id']),**terms.model_dump(mode='json')}


def matching_handback(terms, receipt, buyer_id):
    claim = receipt.get('proof') or {}
    return (terms is not None and terms['recipient_id']==str(buyer_id)==receipt.get('to_actor')
            and receipt.get('state') in ('received','returned') and not receipt.get('held')
            and (terms['mode'],terms['address'],terms['address']) == (
                claim.get('return_mode'),claim.get('return_address'),claim.get('address')))
