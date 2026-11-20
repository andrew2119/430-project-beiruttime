"""Listing invalidation payloads. Resource revisions stay in their source namespace."""

from typing import Annotated, Literal
from uuid import UUID

from pydantic import BeforeValidator, Field, StrictBool, StrictInt, model_validator

from bt_contracts_core.models import Contract


INVALIDATION_PATH = "/internal/v1/listing-invalidations/events"
AUCTION = frozenset({"auction.opened.v1", "auction.rules-updated.v1"})
WATCH = frozenset({"orders.watch-registered.v1", "orders.fenced.v1"})
ORDER = frozenset({"orders.reserved.v1", "orders.state-changed.v1", "orders.intake-recorded.v1"})
EXPIRY = "orders.commitment-expired.v3"
PRIVATE_REVIEW = "eligibility.private-review-changed.v1"
PRIVATE_SELLER = "identity.private-seller-reviewed.v1"
BUSINESS_ONBOARDED = "identity.business-onboarded.v1"
BUSINESS_STATUS = "identity.business-status-changed.v1"
MEMBERSHIP = "identity.membership-changed.v1"

SOURCE_TYPES = {
    "auction": AUCTION,
    "orders": WATCH | ORDER | {EXPIRY},
    "eligibility": frozenset({PRIVATE_REVIEW}),
    "identity": frozenset({PRIVATE_SELLER, BUSINESS_ONBOARDED, BUSINESS_STATUS, MEMBERSHIP}),
}


class CatalogDestination:
    """Select the scoped ingress for the sending service's listing events."""

    def __init__(self, client, source):
        self.client = client
        self.timeout = client.timeout
        self.source = source
        self.event_types = SOURCE_TYPES[source]

    async def request(self, method, path, **kwargs):
        event = kwargs.get("json")
        if (
            method == "POST"
            and path == "/internal/v1/events"
            and isinstance(event, dict)
            and event.get("source") == self.source
            and isinstance(event.get("type"), str)
            and event["type"] in self.event_types
        ):
            path = INVALIDATION_PATH
        return await self.client.request(method, path, **kwargs)

    async def aclose(self):
        await self.client.aclose()


def require_boolean(value):
    if type(value) is not bool:
        raise ValueError("Expected a boolean")
    return value


FalseFlag = Annotated[Literal[False], BeforeValidator(require_boolean)]
TrueFlag = Annotated[Literal[True], BeforeValidator(require_boolean)]


class Revision(Contract):
    revision: StrictInt = Field(ge=1)


class Allocation(Revision):
    resource_id: UUID


class Expiry(Revision):
    order_id: UUID
    watch_id: UUID
    listing_id: UUID
    watch_revision: StrictInt = Field(ge=1)
    outcome: Literal["release", "hold"]
    automatic_relist: FalseFlag
    automatic_runner_up: FalseFlag
    next_action: Literal["none", "operator_reconciliation"]
    follow_up_hours: StrictInt | None

    @model_validator(mode="after")
    def disposition(self):
        expected = ("none", None) if self.outcome == "release" else ("operator_reconciliation", 24)
        if (self.next_action, self.follow_up_hours) != expected:
            raise ValueError("Expiry decision differs")
        return self


class PrivateReview(Revision):
    schema_version: Literal["eligibility.private-review-changed.v1"]
    case_id: UUID


class PrivateSellerReviewed(Revision):
    subject_id: UUID
    review_id: UUID
    application_id: UUID
    application_revision: StrictInt = Field(ge=1)
    state: Literal["correction", "approved", "rejected", "suspended"]
    reviewer_id: UUID

    @model_validator(mode="after")
    def distinct_review(self):
        if self.subject_id == self.reviewer_id:
            raise ValueError("Review subject and reviewer must differ")
        return self


class BusinessOnboarded(Revision):
    business_id: UUID
    kind: Literal["dealer", "brand"]
    sample: StrictBool


class BusinessStatus(Revision):
    business_id: UUID
    state: Literal["active", "revoked"]


class Membership(Revision):
    subject_id: UUID
    business_id: UUID
    state: Literal["active", "suspended", "revoked"]
    revoke_sessions: TrueFlag


class CurrentOrder(Revision):
    order_id: UUID
    watch_id: UUID
    listing_id: UUID


class CurrentCase(Revision):
    case_id: UUID


class CurrentPrivateReview(Revision):
    subject_id: UUID
    review_id: UUID
    application_id: UUID
    application_revision: StrictInt = Field(ge=1)


class CurrentMembership(Revision):
    subject_id: UUID
    business_id: UUID
