"""Deploy-applied photos for the seed's own drafts: one licensed repository photo each.

Each photo passes the same hash, byte, attribution and image normalization checks as the app's
demonstration upload, and is stored as that upload stores it (media row, variants, gallery, event).
A photo is attached only to a draft the seed's ownership record holds and nobody has touched yet
(revision 1, no photos), whose owner Identity's newest signed handoff, by Identity's order, still vouches for
while it is fresh (`handoff.admitted()`), and the media row, each variant and the event are entered in that
record. The attaching transaction checks that handoff under the holder's lock and keeps it through its write and
commit, so a withdrawal cannot arrive in between. Such a draft whose handoff does not vouch for its owner now is
counted by the reason and gets no photo.
A complete earlier run, or a draft its seller has already edited, is left as it is; a run after a
failed photo step attaches the photo it missed.
A photo the seed attached earlier whose credited file or credit has since changed in the repository is replaced
in place on the next run (refreshed): the same media id and gallery, the new bytes, sizes and credit, so a
corrected photo or credit reaches a demo that is already seeded. Only the seed's own media row and variants, still
the ones it wrote, are rewritten; any other row is left as it is.
Photos are decoded in a worker thread outside any transaction, within the seed's time budget: at most
PREPARE_SECONDS of decoding per run, so a large catalogue gets the rest of its photos on the next deploy and says
so (photos_waiting) instead of running out of time.
Each demo catalogue watch's photo is its own licensed photo from demo/catalogue-images.json. Once photos are
attached, the catalogue's ready drafts are published (listings.deploy_publish).
"""
import asyncio
import hashlib
import json
import os
import time
from pathlib import Path
from bt_runtime import demo_seed
from modules.listings.deploy_publish import publish
from modules.listings.handoff import REASONS, admitted
from modules.listings.repository import emit
from .images import MAX_BYTES, attribution_matches, embed_attribution, normalize

# The repository's illustrative photo for each seed watch (the same pairing as its DEMO-WATCH fixtures).
PHOTOS = {"auction": "IMG-03", "buy-now": "IMG-05", "spare": "IMG-10"}
# The catalogue's own credits, beside the repository's images-manifest.json.
CATALOGUE_MANIFEST = "catalogue-images.json"
PREPARE_SECONDS = 12
UNTOUCHED = """SELECT * FROM catalog_listings WHERE id=$1 AND demo_key=$2 AND is_demo AND status='draft'
    AND revision=1 AND cardinality(photo_ids)=0"""


def asset_id(listing) -> str:
    return listing.watch["photo"] if listing.catalogue else PHOTOS[listing.item]


def photo_path(root: Path, file: str) -> Path:
    """A credited photo's file under the demo root's watches folder: a bare name, or one in its catalogue folder."""
    parts = Path(file).parts
    if len(parts) == 2 and parts[0] == "catalogue" and parts[1] not in ("", ".", ".."):
        return root / "watches" / "catalogue" / parts[1]
    return root / "watches" / Path(file).name


def photo(root: Path, assets: dict, asset_id: str):
    asset = assets[asset_id]
    content = photo_path(root, asset["file"]).read_bytes()
    if len(content) > MAX_BYTES or hashlib.sha256(content).hexdigest() != asset["local_sha256"]:
        raise ValueError("Seed photo hash or byte limit")
    if not asset.get("license_url") or not attribution_matches(content, asset):
        raise ValueError("Seed photo attribution")
    variants = normalize(content)
    embed_attribution(variants, asset)
    return content, variants


def manifests(root: Path, catalogue: bool) -> dict:
    files = ["images-manifest.json", *([CATALOGUE_MANIFEST] if catalogue else [])]
    assets = {}
    for name in files:
        for asset in json.loads((root / name).read_text())["assets"]:
            if asset["id"] in assets:
                raise ValueError("Seed photo credit repeated")
            assets[asset["id"]] = asset
    return assets


def credits(ids) -> dict:
    """Every credit the asset ids need, read from the demo root's manifests."""
    return manifests(demo_root(), any(item not in PHOTOS.values() for item in ids))


def demo_root() -> Path:
    return Path(os.getenv("BT_DEMO_ROOT", "/app/demo"))


def outdated(asset: dict, stored) -> bool:
    """Whether a photo the seed stored no longer matches its credited file: the file or its credit changed."""
    credit = json.loads(stored["credit"]) if isinstance(stored["credit"], str) else stored["credit"]
    return stored["content_hash"] != asset["local_sha256"] or credit != asset


def prepare(ids, seconds: float = PREPARE_SECONDS, assets: dict | None = None):
    """The credits and the checked, normalized photos for the asset ids, in order, until `seconds` have passed:
    ids left over are prepared on a later run."""
    root = demo_root()
    assets = credits(ids) if assets is None else assets
    prepared, stop = {}, time.monotonic() + seconds
    for item in ids:
        if prepared and time.monotonic() >= stop:
            break
        prepared[item] = photo(root, assets, item)
    return assets, prepared


async def needs_photo(tx, listing, lock=False) -> str | None:
    """'attach' for the seed's own untouched draft whose owner Identity's newest handoff vouches for now, the
    reason (handoff.REASONS) for such a draft whose handoff does not, else None. The holder's lock it takes is
    kept until the caller's transaction ends."""
    if not await demo_seed.owned(tx, "catalog_listings", {"id": listing.id}, listing.key):
        return None
    if not await tx.fetchrow(UNTOUCHED + (" FOR UPDATE SKIP LOCKED" if lock else ""), listing.id, listing.key):
        return None
    return await admitted(tx, listing.sample_set, listing.holder) or "attach"


async def apply(settings):
    if not demo_seed.enabled():
        return {"skipped": "switch"}
    # Every run reports the same counts, so a rerun is comparable with the run before it.
    counts = {"attached": 0, "refreshed": 0, "unchanged": 0, "photos_waiting": 0, "published": 0,
              "orders_waiting": 0, **dict.fromkeys(REASONS, 0)}
    pending, held = [], []
    async with demo_seed.transaction(settings.database_url, "catalog-media") as tx:
        for listing in demo_seed.listings():
            need = await needs_photo(tx, listing)
            if need == "attach":
                pending.append(listing)
            elif need is None and (stored := await stored_photo(tx, listing)):
                held.append((listing, stored))
            else:
                counts[need or "unchanged"] += 1
    results = [await attach(settings, pending, held)] if pending or held else []
    catalogue = [listing for listing in demo_seed.listings() if listing.catalogue]
    if catalogue:
        results.append(await publish(settings, catalogue))
    for result in results:
        for name, value in result.items():
            counts[name] = counts.get(name, 0) + value
    return counts


async def stored_photo(tx, listing):
    """The hash and credit of the photo the seed attached to this listing, while its media row is still the seed's
    own; else None."""
    if not await demo_seed.owned(tx, "catalog_media", {"id": listing.photo_id}, listing.key):
        return None
    return await tx.fetchrow(
        "SELECT content_hash,credit FROM catalog_media WHERE id=$1 AND listing_id=$2 AND kind='public_photo'",
        listing.photo_id,
        listing.id,
    )


async def attach(settings, pending, held=()) -> dict:
    counts = {"attached": 0, "refreshed": 0, "unchanged": 0, "photos_waiting": 0}
    loop = asyncio.get_running_loop()
    # Read and decoded in the loop's executor, outside any transaction, so no lock is held meanwhile and the
    # seed's total budget still bounds it.
    assets = await loop.run_in_executor(
        None, credits, [asset_id(entry) for entry in [*pending, *(listing for listing, _ in held)]])
    stale = [listing for listing, stored in held if outdated(assets[asset_id(listing)], stored)]
    counts["unchanged"] += len(held) - len(stale)
    if not pending and not stale:
        return counts
    assets, prepared = await loop.run_in_executor(
        None, prepare, list(dict.fromkeys(asset_id(entry) for entry in [*pending, *stale])), PREPARE_SECONDS, assets)
    async with demo_seed.transaction(settings.database_url, "catalog-media") as tx:
        for listing in stale:
            if asset_id(listing) not in prepared:
                counts["photos_waiting"] += 1
                continue
            counts["refreshed" if await refresh(tx, listing, assets, prepared) else "unchanged"] += 1
        for listing in pending:
            if asset_id(listing) not in prepared:
                counts["photos_waiting"] += 1
                continue
            need = await needs_photo(tx, listing, lock=True)
            if need != "attach":
                counts[need or "unchanged"] += 1
                continue
            content, variants = prepared[asset_id(listing)]
            detail = variants["detail"]
            media = await tx.fetchval(
                """INSERT INTO catalog_media(id,listing_id,kind,content_hash,source_bytes,mime,width,height,credit,
                private_bytes) VALUES($1,$2,'public_photo',$3,$4,'image/jpeg',$5,$6,$7::jsonb,NULL)
                ON CONFLICT DO NOTHING RETURNING id""",
                listing.photo_id,
                listing.id,
                hashlib.sha256(content).hexdigest(),
                len(content),
                detail["width"],
                detail["height"],
                json.dumps(assets[asset_id(listing)]),
            )
            if media is None:
                demo_seed.report("catalog-media", f"foreign {listing.key}: pinned photo id already in use")
                counts["unchanged"] += 1
                continue
            await demo_seed.record(tx, listing.key, "catalog_media", {"id": media})
            for name, value in variants.items():
                await tx.execute(
                    "INSERT INTO catalog_media_variants(media_id,variant,width,height,content) VALUES($1,$2,$3,$4,$5)",
                    media, name, value["width"], value["height"], value["content"])
                await demo_seed.record(tx, listing.key, "catalog_media_variants", {"media_id": media, "variant": name})
            row = await tx.fetchrow(
                """UPDATE catalog_listings SET photo_ids=array_append(photo_ids,$2),cover_id=coalesce(cover_id,$2),
                revision=revision+1,updated_at=now() WHERE id=$1 RETURNING *""",
                listing.id,
                media,
            )
            async with demo_seed.events(tx, listing.key):
                await emit(tx, demo_seed.REQUEST, row, "media-updated")
            counts["attached"] += 1
    return counts


async def refresh(tx, listing, assets, prepared) -> bool:
    """Rewrite the seed's own stored photo for this listing with the prepared file and its credit, in place.

    Only while the media row and every variant are still the ones the seed wrote, each locked without waiting;
    the rewritten rows are entered in the ownership record again as the seed's newest writes."""
    if not await demo_seed.locked_owned(tx, "catalog_media", {"id": listing.photo_id}, listing.key,
                                        "t.listing_id=$4 AND t.kind='public_photo'", (listing.id,), "FOR UPDATE"):
        return False
    content, variants = prepared[asset_id(listing)]
    for name in variants:
        if not await demo_seed.locked_owned(tx, "catalog_media_variants", {"media_id": listing.photo_id,
                                                                           "variant": name}, listing.key,
                                            lock="FOR UPDATE"):
            return False
    detail = variants["detail"]
    await tx.execute(
        "UPDATE catalog_media SET content_hash=$2,source_bytes=$3,width=$4,height=$5,credit=$6::jsonb WHERE id=$1",
        listing.photo_id,
        hashlib.sha256(content).hexdigest(),
        len(content),
        detail["width"],
        detail["height"],
        json.dumps(assets[asset_id(listing)]),
    )
    await demo_seed.record(tx, listing.key, "catalog_media", {"id": listing.photo_id})
    for name, value in variants.items():
        await tx.execute(
            "UPDATE catalog_media_variants SET width=$3,height=$4,content=$5 WHERE media_id=$1 AND variant=$2",
            listing.photo_id, name, value["width"], value["height"], value["content"])
        await demo_seed.record(tx, listing.key, "catalog_media_variants",
                               {"media_id": listing.photo_id, "variant": name})
    return True
