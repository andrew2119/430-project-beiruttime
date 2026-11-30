"""Current public facts about one seller, read from the identity records. No fixture fallback."""
from datetime import timezone
from uuid import UUID

import asyncpg

# A person who sells privately is never named publicly.
PRIVATE_NAME = "Private seller"
VERIFICATION = {"private": "private_seller_approved", "dealer": "dealer_business_verified",
                "brand": "brand_business_verified"}

# The business an active account is currently allowed to publish listings for.
BUSINESS = """SELECT DISTINCT b.id, b.public_name, b.kind, b.revision, b.created_at
FROM identity_accounts a
JOIN identity_access_grants g ON g.subject_id = a.id AND g.revoked_at IS NULL
JOIN l02_businesses b ON b.id = g.organization_id
WHERE a.id = $1 AND a.status = 'active' AND g.role = b.kind
  AND 'identity.listings.publish' = ANY(g.permissions) AND b.state = 'active'
LIMIT 2"""

PRIVATE = """SELECT a.created_at, p.revision
FROM identity_accounts a
JOIN identity_private_applications p ON p.subject_id = a.id AND p.status = 'approved'
WHERE a.id = $1 AND a.status = 'active' AND EXISTS (
  SELECT 1 FROM identity_access_grants g
  WHERE g.subject_id = a.id AND g.revoked_at IS NULL AND g.role = 'private_seller'
    AND g.organization_id IS NULL AND 'identity.listings.publish' = ANY(g.permissions))"""


def _ready(subject, kind, name, since, revision):
    return {"identity": {
        "state": "ready", "subject_id": subject, "active": True, "public_permitted": True,
        "kind": kind, "organization_active": kind != "private", "public_name": name,
        "city_permitted": False, "city": None, "member_since": since.astimezone(timezone.utc).isoformat(),
        "verification": VERIFICATION[kind], "revision": revision}}


async def current_facts(pool, subject, page):
    """Identity only: sales, reviews and listings have no released source here and stay unavailable."""
    try:
        account = UUID(subject)
    except ValueError:
        return {"identity": {"state": "denied"}}
    try:
        async with pool.acquire() as connection:
            businesses = await connection.fetch(BUSINESS, account)
            if len(businesses) > 1:
                return {"identity": {"state": "unavailable"}}
            if businesses:
                row = businesses[0]
                return _ready(subject, row["kind"], row["public_name"], row["created_at"], row["revision"])
            person = await connection.fetchrow(PRIVATE, account)
    except (asyncpg.PostgresError, asyncpg.InterfaceError):
        return {"identity": {"state": "unavailable"}}
    if person is None:
        return {"identity": {"state": "denied"}}
    return _ready(subject, "private", PRIVATE_NAME, person["created_at"], person["revision"])
