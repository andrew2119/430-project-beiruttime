"""Deploy-applied publication of the demo set's catalogue (bt_runtime.demo_catalogue), after its photos.

A catalogue draft is published only while it is still exactly as the seed left it (its own draft, revision 2,
its one seed photo attached), Identity's newest signed handoff still vouches for its owner (`handoff.admitted()`,
checked under the holder's lock, which the publishing transaction keeps through its commit), and Orders already
answers for its physical watch: available, marked demo, for this listing and its way to buy (Orders' own seed
step registers it). Publication then writes what the app's own publication writes: the succeeded publication
record, the published listing with its Orders registration proof and fee terms, and the published event.
The fee terms follow the current usd-v2 schedule (3% buyer fee, 5% seller commission, sample shipping and tax at
zero), validated by the same quote model the app stores; Pricing keeps no quote for them, so removal leaves
nothing behind there. Each row and event is entered in the seed's ownership record, the publication record after
its listing so removal deletes it first.
A draft whose watch Orders does not answer for yet waits for a later deploy (deploy Orders, then Catalog).
"""
import asyncio
import json
import os
from datetime import timedelta

import httpx

from bt_runtime import demo_catalogue, demo_seed
from .handoff import admitted
from .quotes import PublicationQuote
from .repository import emit, unpack

RULES_VERSION = "usd-v2"
BUYER_FEE_BPS = 300
SELLER_COMMISSION_BPS = 500
POLICY = {
    "revision": 2,
    "buyer_fee_bps": BUYER_FEE_BPS,
    "seller_commission_bps": SELLER_COMMISSION_BPS,
    "shipping": "sample_zero",
    "tax": "sample_zero",
    "fx": "not_applied",
    "currency_exponents": {"USD": 2, "LBP": 2},
}
QUOTE_MINUTES = 15
# A draft exactly as the seed's photo step left it.
READY = """SELECT * FROM catalog_listings WHERE id=$1 AND demo_key=$2 AND is_demo AND status='draft' AND NOT is_hidden
    AND revision=2 AND photo_ids=ARRAY[$3::uuid] FOR UPDATE SKIP LOCKED"""
ORDERS_SECONDS = 2.5
ORDERS_CONCURRENCY = 8


def orders_url() -> str:
    # The same address the app's own publication reaches Orders at.
    return os.getenv("BT_ORDERS_URL", os.getenv("ORDERS_URL", "http://orders:8000"))


def half_up(price_minor: int, bps: int) -> int:
    return (price_minor * bps + 5000) // 10000


def fee_terms(listing, owner, price_minor: int, now) -> dict:
    """The publication's fee terms for a seed listing at revision 2, in the stored quote's exact shape."""
    buyer_fee = half_up(price_minor, BUYER_FEE_BPS)
    commission = half_up(price_minor, SELLER_COMMISSION_BPS)
    quote = PublicationQuote(
        id=demo_seed.seed_id(listing.key + ":quote"),
        owner_id=owner,
        revision=1,
        subject_id=listing.id,
        subject_revision=2,
        purpose="purchase",
        source="sample",
        source_verified=False,
        schedule_id=RULES_VERSION,
        currency="USD",
        price_minor=price_minor,
        minor_unit_exponent=2,
        buyer_fee_minor=buyer_fee,
        seller_commission_minor=commission,
        seller_net_minor=price_minor - commission,
        shipping_minor=0,
        tax_minor=0,
        payable_minor=price_minor + buyer_fee,
        sample=True,
        rounding="half_up",
        fx=None,
        commission_basis="price_excluding_buyer_fee_shipping_tax",
        policy=POLICY,
        created_at=now,
        expires_at=now + timedelta(minutes=QUOTE_MINUTES),
        reviewed_at=now,
    )
    return quote.model_dump(mode="json")


def registration(listing, answer) -> dict | None:
    """Orders' answer for a listing's physical watch, as the publication proof keeps it, or None unless Orders has
    it available, marked demo, for exactly this listing and way to buy."""
    sale_mode = demo_catalogue.WAYS[listing.watch["way"]][1]
    if (
        not isinstance(answer, dict)
        or answer.get("watch_id") != str(listing.watch_id)
        or answer.get("listing_id") != str(listing.id)
        or answer.get("sale_mode") != sale_mode
        or answer.get("is_demo") is not True
        or answer.get("status") != "available"
        or type(answer.get("revision")) is not int
        or answer["revision"] < 1
    ):
        return None
    return {name: answer[name] for name in ("watch_id", "listing_id", "sale_mode", "revision")}


async def registrations(listings) -> dict:
    """Each listing's Orders registration proof, by listing id; a listing Orders does not answer for is absent."""
    found = {}
    gate = asyncio.Semaphore(ORDERS_CONCURRENCY)
    async with httpx.AsyncClient(base_url=orders_url(), timeout=ORDERS_SECONDS) as client:

        async def one(listing):
            async with gate:
                try:
                    response = await client.get(f"/v1/listings/{listing.id}/availability")
                    proof = registration(listing, response.json()) if response.status_code == 200 else None
                except (httpx.HTTPError, ValueError):
                    proof = None
            if proof is not None:
                found[listing.id] = proof

        await asyncio.gather(*(one(listing) for listing in listings))
    return found


async def publish(settings, listings) -> dict:
    """Publish the seed's catalogue drafts that are ready; counts by outcome."""
    counts = {"published": 0, "orders_waiting": 0}
    candidates = []
    async with demo_seed.transaction(settings.database_url, "catalog-publish") as tx:
        for listing in listings:
            if await demo_seed.owned(tx, "catalog_listings", {"id": listing.id}, listing.key) and await tx.fetchval(
                "SELECT status='draft' FROM catalog_listings WHERE id=$1", listing.id):
                candidates.append(listing)
    if not candidates:
        return counts
    # Asked outside any transaction, so no lock is held while Orders answers.
    proofs = await registrations(candidates)
    async with demo_seed.transaction(settings.database_url, "catalog-publish") as tx:
        for listing in candidates:
            proof = proofs.get(listing.id)
            if proof is None:
                demo_seed.report("catalog-publish", f"waiting {listing.key}: Orders has not registered its watch")
                counts["orders_waiting"] += 1
                continue
            if not await demo_seed.owned(tx, "catalog_listings", {"id": listing.id}, listing.key):
                continue
            row = await tx.fetchrow(READY, listing.id, listing.key, listing.photo_id)
            if row is None:
                continue
            refusal = await admitted(tx, listing.sample_set, listing.holder)
            if refusal is not None:
                counts[refusal] = counts.get(refusal, 0) + 1
                continue
            now = await tx.fetchval("SELECT clock_timestamp()")
            quote = fee_terms(listing, row["owner_subject_id"], unpack(row["facts"])["price_minor"], now)
            operation = await tx.fetchval(
                """INSERT INTO catalog_publications(id,listing_id,actor_id,base_revision,request,status)
                VALUES($1,$2,$3,$4,$5::jsonb,'succeeded') ON CONFLICT DO NOTHING RETURNING id""",
                demo_seed.seed_id(listing.key + ":publication"),
                listing.id,
                row["owner_subject_id"],
                row["revision"],
                json.dumps({"fee_quote_id": quote["id"], "rules_version": RULES_VERSION}),
            )
            if operation is None:
                demo_seed.report("catalog-publish", f"foreign {listing.key}: a publication record already exists")
                counts["foreign"] = counts.get("foreign", 0) + 1
                continue
            await demo_seed.record(tx, listing.key, "catalog_publications", {"id": operation})
            published = await tx.fetchrow(
                """UPDATE catalog_listings SET status='published',revision=revision+1,published_at=now(),updated_at=now(),
                registration=$2::jsonb,fee_snapshot=$3::jsonb,rules_version=$4 WHERE id=$1 RETURNING *""",
                listing.id,
                json.dumps(proof),
                json.dumps(quote),
                RULES_VERSION,
            )
            async with demo_seed.events(tx, listing.key):
                await emit(tx, demo_seed.REQUEST, published, "published")
            counts["published"] += 1
    return counts
