"""Deploy-applied sample drafts: each set's private seller's auction watch, and its sample business's
Buy Now watch and a spare listing for the report step, owned by that business's sample staff; and the demo set's
catalogue (bt_runtime.demo_catalogue), which the photo step publishes (deploy_publish).

Drafts only, written as the app's own draft save writes them (row and draft-saved event), and each row
and event is entered in the seed's ownership record. Nothing is published, quoted, reserved or auctioned
here, so no auction window exists to move. Publishing stays a person's click in the app, with every
publication check the app runs. A pinned id, demo key or watch id held by a row the seed did not insert
is logged as foreign and never touched.
A draft is admitted only while Identity's newest signed handoff for that set's seller, or for its staff and
their business, by Identity's order, verifies, is ready, fresh and names exactly the owner account and business
the draft gets (`handoff.admitted()`), checked under that holder's lock, which this step's transaction keeps
through its write and commit: with none yet it waits, one Identity withdrew or one too old waits for a later
deploy, and a newest one that is missing, fails its check or names anything else refuses it; an older handoff
never stands in. While a handoff for that holder is arriving the draft is skipped as busy.
"""
from bt_contracts.catalog.listings.v1 import WatchFacts, incomplete
from bt_runtime import demo_catalogue, demo_seed
from .handoff import REASONS, admitted
from .repository import emit

# Each slot is one watch of the repository's 16-watch list (demo/listings.json), with the same facts: the
# private seller's auction watch DEMO-WATCH-05, and the business's Buy Now watch DEMO-WATCH-02 and spare
# DEMO-WATCH-10 (the watch the rival reserves).
WATCHES = {
    "auction": {
        "brand": "Seiko", "model": "Automatic 21 Jewels", "reference": "DEMO-WATCH-05", "year": 1974,
        "sale_mode": "auction", "price_minor": 22000,
        "condition": "A 1970s automatic inherited from the family. Runs and winds; the day-date changes at"
                     " midnight. Strap is aftermarket.",
        "case_wear": "Patina on the dial edge and light scratches on the case.",
    },
    "buy-now": {
        "brand": "Seiko", "model": "5 Sports SNZH53", "reference": "DEMO-WATCH-02", "year": 2016,
        "sale_mode": "fixed_price", "price_minor": 24000,
        "condition": "Automatic movement running well. Original bracelet sized for a 19 cm wrist with two spare"
                     " links.",
        "case_wear": "Small scratch on the left lug; crystal clear.",
    },
    "spare": {
        "brand": "Casio", "model": "G-Shock DW-5600", "reference": "DEMO-WATCH-10", "year": 2021,
        "sale_mode": "fixed_price", "price_minor": 9500,
        "condition": "The square G-Shock, barely worn. Light, alarm and stopwatch all work; resin strap still"
                     " supple.",
        "case_wear": "Resin case clean with no cracks.",
    },
}
LOCATIONS = {"private": "Achrafieh, Beirut", "dealer": "Hamra, Beirut"}
PRIVATE_LABEL = "Demonstration private seller"
# One log line for each refusal a person can act on; a handoff not yet received is only counted.
REFUSALS = {
    "busy": "busy {key}: an Identity handoff for its holder is arriving",
    "unkeyed": "refused {key}: BT_DEMO_SEED_HANDOFF_PUBLIC_KEY is missing or wrongly set",
    "invalid": "refused {key}: the newest Identity handoff is missing or fails its check",
    "mismatched": "refused {key}: the Identity handoff differs",
    "withdrawn": "waiting {key}: Identity withdrew its handoff",
    "stale": "waiting {key}: the Identity handoff is not fresh; deploy Identity, then Catalog",
}


def label(listing) -> str:
    # The labels the app's own draft save writes for a demo private draft and a sample business's draft.
    if listing.seller == "private":
        return PRIVATE_LABEL
    if listing.holder != "staff":
        return "Demonstration " + demo_seed.lister(listing.sample_set, listing.holder).business.public_name
    return "Demonstration " + demo_seed.business(listing.sample_set).public_name


def seller(listing):
    """Owner account and business of a seed draft: the set's private seller, its sample staff and business, or a
    catalogue lister and the profile they list for, exactly as Identity's handoff for that holder names them."""
    return demo_seed.handoff_ids(listing.sample_set, listing.holder)


def catalogue_facts(watch: dict) -> WatchFacts:
    """A catalogue watch's facts: its public facts, its demo price and its condition as written."""
    included = list(watch["included"])
    return WatchFacts(
        brand=watch["brand"],
        model=watch["model"],
        reference=watch["reference"],
        year=watch["year"],
        condition=f"{watch['condition']} Case {watch['size_mm']:g} mm. Movement: {watch['movement']}.",
        component_wear=dict(watch["wear"]),
        location=watch["location"],
        included=included,
        no_documents="papers" not in included,
        modified=False,
        modifications=[],
        ownership_confirmed=True,
        sale_mode=demo_catalogue.WAYS[watch["way"]][0],
        currency="USD",
        price_minor=watch["price_usd"] * 100,
    )


def facts(listing) -> WatchFacts:
    if listing.catalogue:
        value = catalogue_facts(listing.watch)
        if incomplete(value, 1):
            raise ValueError("Seed watch facts are incomplete")
        return value
    watch = WATCHES[listing.item]
    value = WatchFacts(
        brand=watch["brand"],
        model=watch["model"],
        reference=watch["reference"],
        year=watch["year"],
        condition=watch["condition"],
        component_wear={"case": watch["case_wear"]},
        location=LOCATIONS[listing.seller],
        included=[],
        no_documents=True,
        modified=False,
        modifications=[],
        ownership_confirmed=True,
        sale_mode=watch["sale_mode"],
        currency="USD",
        price_minor=watch["price_minor"],
    )
    # Complete once its one photo is attached, so Publish is the only step left for the seller.
    if incomplete(value, 1):
        raise ValueError("Seed watch facts are incomplete")
    return value


async def apply(settings):
    if not demo_seed.enabled():
        return {"skipped": "switch"}
    counts = {"created": 0, "kept": 0, "foreign": 0, **dict.fromkeys(REASONS, 0)}
    async with demo_seed.transaction(settings.database_url, "catalog-listings") as tx:
        for listing in demo_seed.listings():
            if await demo_seed.owned(tx, "catalog_listings", {"id": listing.id}, listing.key):
                counts["kept"] += 1
                continue
            refusal = await admitted(tx, listing.sample_set, listing.holder)
            if refusal is not None:
                if refusal in REFUSALS:
                    demo_seed.report("catalog-listings", REFUSALS[refusal].format(key=listing.key))
                counts[refusal] += 1
                continue
            owner, organization = seller(listing)
            row = await tx.fetchrow(
                """INSERT INTO catalog_listings(id,owner_subject_id,organization_id,seller_type,seller_label,
                physical_watch_id,facts,is_demo,demo_key) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,true,$8)
                ON CONFLICT DO NOTHING RETURNING *""",
                listing.id,
                owner,
                organization,
                listing.seller,
                label(listing),
                listing.watch_id,
                facts(listing).model_dump_json(),
                listing.key,
            )
            if row is None:
                demo_seed.report("catalog-listings", f"foreign {listing.key}: pinned id, key or watch already in use")
                counts["foreign"] += 1
                continue
            await demo_seed.record(tx, listing.key, "catalog_listings", {"id": row["id"]})
            async with demo_seed.events(tx, listing.key):
                await emit(tx, demo_seed.REQUEST, row, "draft-saved")
            counts["created"] += 1
    return counts
