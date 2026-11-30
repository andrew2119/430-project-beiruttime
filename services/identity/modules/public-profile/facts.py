"""Current public facts for one seller profile.

A dealer profile is one active dealer business; a private profile is one active account with an
approved private-seller application, shown without any personal name. Released sales and reviews
have no public source yet, so those sections are not supplied and the profile leaves them out.
"""
import os
from datetime import timezone
from uuid import UUID
import asyncpg
from bt_bulkheads import DependencyClient, Unavailable

# The same wording listing pages use for a private seller; never a personal name.
PRIVATE_NAME = {"en": "Private seller", "ar": "بائع خاص"}
LISTING_STATE = "available_published"


async def lifecycle(app, stop):
    client = DependencyClient("catalog.seller-listings.v1", os.environ.get("BT_CATALOG_API_URL", "http://catalog:8000"),
                              timeout=1.2, concurrency=8, failure_threshold=3, cooldown=5)
    app.state.public_profile_catalog = client
    try:
        await stop.wait()
    finally:
        await client.aclose()


def language(accept):
    first = (accept or "").split(",")[0].split(";")[0].strip().lower()
    return "ar" if first == "ar" or first.startswith("ar-") else "en"


async def seller(pool, subject):
    """Return (kind, facts row) for a public seller, or None when nobody may be shown."""
    try:
        key = UUID(subject)
    except ValueError:
        return None
    async with pool.acquire(timeout=.5) as conn:
        business = await conn.fetchrow(
            "SELECT public_name,revision,created_at FROM l02_businesses"
            " WHERE id=$1 AND kind='dealer' AND state='active' AND 'sales'=ANY(capabilities)", key)
        if business:
            return "dealer", business
        private = await conn.fetchrow(
            "SELECT a.created_at,p.revision FROM identity_accounts a JOIN identity_private_applications p ON p.subject_id=a.id"
            " WHERE a.id=$1 AND a.status='active' AND p.status='approved'", key)
    return ("private", private) if private else None


async def listings(client, kind, subject, page, revision):
    if client is None:
        return {"state": "unavailable"}
    response = await client.request("GET", f"/v1/discovery/sellers/{kind}/{subject}/listings", params={"page": page})
    if isinstance(response, Unavailable) or response.status_code != 200:
        return {"state": "unavailable"}
    try:
        body = response.json()
    except ValueError:
        return {"state": "unavailable"}
    if not isinstance(body, dict) or body.get("seller_kind") != kind or body.get("seller_id") != subject:
        return {"state": "unavailable"}
    return {"state": "ready", "subject_id": subject, "identity_revision": revision, "page": body.get("page"), "total": body.get("total"),
            "items": [dict(item, seller_id=subject, state=LISTING_STATE) if isinstance(item, dict) else item for item in body.get("items", [])]}


def provider_for(app, accept_language=None):
    async def provider(subject, page):
        try:
            found = await seller(app.state.pool, subject)
        except (OSError, asyncpg.PostgresError, asyncpg.InterfaceError):
            return {"identity": {"state": "unavailable"}}
        if found is None:
            # Unknown, inactive and unapproved sellers are one answer: not shown to visitors.
            return {"identity": {"state": "ready", "subject_id": subject, "active": False, "public_permitted": False}}
        kind, row = found
        revision = row["revision"]
        identity = {"state": "ready", "subject_id": subject, "active": True, "public_permitted": True, "kind": kind,
                    "organization_active": kind == "dealer",
                    "public_name": row["public_name"] if kind == "dealer" else PRIVATE_NAME[language(accept_language)],
                    "member_since": row["created_at"].astimezone(timezone.utc).isoformat(),
                    "verification": "dealer_business_verified" if kind == "dealer" else "private_seller_approved",
                    "revision": revision}
        return {"identity": identity, "listings": await listings(getattr(app.state, "public_profile_catalog", None), kind, subject, page, revision)}
    return provider
