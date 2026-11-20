"""Current Identity revision bindings for Catalog listing invalidations."""

from uuid import UUID

from bt_contracts.catalog.listings.invalidations import CurrentMembership, CurrentPrivateReview
from fastapi import APIRouter, Depends, HTTPException, Request

from .eligibility import catalog_service


router = APIRouter(
    prefix="/internal/v1/listing-invalidations",
    dependencies=[Depends(catalog_service)],
)


@router.get("/businesses/{business_id}/members/{subject_id}", response_model=CurrentMembership)
async def current_membership(business_id: UUID, subject_id: UUID, request: Request):
    async with request.app.state.pool.acquire() as tx:
        row = await tx.fetchrow(
            """SELECT business_id,subject_id,revision FROM l02_memberships
            WHERE business_id=$1 AND subject_id=$2""",
            business_id,
            subject_id,
        )
    if row is None:
        raise HTTPException(404)
    return dict(row)


@router.get("/subjects/{subject_id}/reviews/{review_id}", response_model=CurrentPrivateReview)
async def current_private_review(subject_id: UUID, review_id: UUID, request: Request):
    async with request.app.state.pool.acquire() as tx:
        row = await tx.fetchrow(
            """SELECT r.applicant_id AS subject_id,r.id AS review_id,
                      r.application_id,r.application_revision,r.revision
            FROM l02_private_reviews r
            JOIN identity_private_applications a ON a.id=r.application_id AND a.subject_id=r.applicant_id
            WHERE r.applicant_id=$1 AND r.id=$2""",
            subject_id,
            review_id,
        )
    if row is None:
        raise HTTPException(404)
    return dict(row)
