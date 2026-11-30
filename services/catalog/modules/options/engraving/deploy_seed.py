"""Deploy-applied engraving option for the Chronaq demo profile: buyer-typed text on the case back.

One option row, published as revision 1 with no price: the brand prices the engraving in its quote.
The row is entered in the seed's ownership record, so the sample removal step takes it away
(kept, and counted as referenced, while a buyer's saved design still uses it).
A run after a complete one keeps the row as it is; a row at the pinned key that the seed did not write
is left alone and counted as foreign.
"""
import json
from uuid import UUID
from bt_runtime import demo_seed
from .schema import validate

SCOPE = "catalog-options-engraving"
TABLE = "l10_options"
# The Chronaq business row the identity seed writes (demo_key("demo", "business", "chronaq")).
BRAND = UUID("fa7a47ed-a18a-555f-8703-3b0cbaeaadff")
KEY = demo_seed.demo_key("demo", "option", "chronaq-engraving")
OPTION = demo_seed.seed_id(KEY)
DEFINITION = {
    "component": "case",
    "label": {"en": "Engraving", "ar": "نقش"},
    "base_models": ["chronaq-watch"],
    "calibers": ["as-fitted"],
    "available": True,
    "details": validate({"position": "case_back", "max_lines": 3, "max_line_length": 24}, "case"),
}


async def apply(settings):
    if not demo_seed.enabled():
        return {"skipped": "switch"}
    if demo_seed.seed_id(demo_seed.demo_key("demo", "business", "chronaq")) != BRAND:
        raise RuntimeError("Chronaq seed id changed")
    counts = {"created": 0, "kept": 0, "foreign": 0}
    row = {"brand_id": BRAND, "kind": "engraving", "option_id": OPTION, "revision": 1}
    async with demo_seed.transaction(settings.database_url, SCOPE) as tx:
        if await demo_seed.owned(tx, TABLE, row, KEY):
            counts["kept"] += 1
            return counts
        written = await tx.fetchval(
            """INSERT INTO l10_options(brand_id,kind,option_id,revision,definition,created_by)
            VALUES($1,'engraving',$2,1,$3::jsonb,$4) ON CONFLICT DO NOTHING RETURNING revision""",
            BRAND, OPTION, json.dumps(DEFINITION), demo_seed.ACTOR,
        )
        if written is None:
            demo_seed.report(SCOPE, f"foreign {KEY}: pinned option already in use")
            counts["foreign"] += 1
            return counts
        await demo_seed.record(tx, KEY, TABLE, row)
        counts["created"] += 1
    return counts
