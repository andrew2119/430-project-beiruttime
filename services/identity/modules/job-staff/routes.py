"""The current people of one business who may handle its jobs, read by service operations only."""
from uuid import UUID

import jwt
from fastapi import APIRouter, Depends, HTTPException, Request

router = APIRouter()
PERMISSION = "business.jobs.write"


async def operations_service(request: Request):
    settings = request.app.state.settings
    if not settings.service_auth_public_key:
        raise HTTPException(503)
    scheme, _, token = request.headers.get("Authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not token or len(token) > 8192:
        raise HTTPException(401)
    try:
        claims = jwt.decode(
            token, settings.service_auth_public_key, algorithms=["RS256"],
            issuer=settings.auth_issuer, audience="identity",
            options={"require": ["exp", "iat", "iss", "aud", "sub", "type"]},
        )
    except jwt.InvalidTokenError:
        raise HTTPException(401) from None
    if claims["type"] != "service" or claims["sub"] != "service-operations":
        raise HTTPException(403)


@router.get("/internal/v1/businesses/{business_id}/job-staff", dependencies=[Depends(operations_service)])
async def job_staff(business_id: UUID, request: Request):
    """Active accounts holding an unrevoked job grant in this one active business, nobody else."""
    async with request.app.state.pool.acquire() as tx:
        state = await tx.fetchval("SELECT state FROM l02_businesses WHERE id=$1", business_id)
        if state is None:
            raise HTTPException(404)
        rows = [] if state != "active" else await tx.fetch(
            """SELECT a.id,a.display_name FROM identity_accounts a
            WHERE a.status='active' AND EXISTS(SELECT 1 FROM identity_access_grants g
              WHERE g.subject_id=a.id AND g.organization_id=$1 AND g.revoked_at IS NULL
              AND $2=ANY(g.permissions))
            ORDER BY a.display_name,a.id LIMIT 200""", business_id, PERMISSION)
    return {"business_id": str(business_id), "active": state == "active",
            "items": [{"subject_id": str(row["id"]), "display_name": row["display_name"]} for row in rows]}
