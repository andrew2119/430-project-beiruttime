"""Care event data V1: receipt-only opaque references, never a buyer notice or approval."""
from uuid import UUID
from pydantic import Field
from bt_contracts_core.models import Contract


class CareEventData(Contract):
    resource_id: UUID
    revision: int = Field(strict=True, ge=1, le=2147483647)


PRODUCERS = {
    'service.directory-published.v1': 'service-operations',
    'service.directory-choice-saved.v1': 'service-operations',
    'catalog.movement-published.v1': 'catalog',
    'catalog.movement-selected.v1': 'catalog',
}


class BusinessChoiceEventData(CareEventData):
    """Care event data V2: the V1 references plus the chosen business, the only recipient. Never a customer detail."""
    organization_id: UUID


# V2 is delivered to the business notice receiver; V1 stays a valid receipt for events already queued.
BUSINESS_NOTICE_PRODUCERS = {
    'service.directory-choice-saved.v2': 'service-operations',
}
