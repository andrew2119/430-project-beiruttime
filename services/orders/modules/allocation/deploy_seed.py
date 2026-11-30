"""Deploy-applied registration of the demo set's catalogue watches (bt_runtime.demo_catalogue).

Catalog publishes each catalogue listing only once Orders answers for its physical watch, so this step registers
each one first, exactly as Catalog's publication asks Orders to: the watch row (available, marked demo, at the
listing revision publication gives it), a register audit row and the watch-registered event. Every row and event
is entered in the seed's ownership record, so removal deletes exactly these and nothing else. A pinned watch id
or listing id already held by a row the seed did not insert is logged as foreign and never touched.
"""
from bt_runtime import demo_catalogue, demo_seed
from .repository import audit, event

# A catalogue draft is revision 1, its attached photo makes it 2 and publication 3: the revision Catalog's own
# publication registers the watch at.
LISTING_REVISION = 3


async def apply(settings):
    if not demo_seed.enabled():
        return {'skipped': 'switch'}
    counts = {'created': 0, 'kept': 0, 'foreign': 0}
    async with demo_seed.transaction(settings.database_url, 'orders-allocation') as tx:
        for listing in demo_seed.catalogue():
            if await demo_seed.owned(tx, 'l08_watches', {'id': listing.watch_id}, listing.key):
                counts['kept'] += 1
                continue
            owner, organization = demo_seed.handoff_ids(listing.sample_set, listing.holder)
            sale_mode = demo_catalogue.WAYS[listing.watch['way']][1]
            created = await tx.fetchval('''INSERT INTO l08_watches(id,listing_id,seller_id,organization_id,
                listing_revision,sale_mode,is_demo) VALUES($1,$2,$3,$4,$5,$6,true) ON CONFLICT DO NOTHING RETURNING id''',
                listing.watch_id, listing.id, owner, organization, LISTING_REVISION, sale_mode)
            if created is None:
                demo_seed.report('orders-allocation', f'foreign {listing.key}: pinned watch or listing already in use')
                counts['foreign'] += 1
                continue
            await demo_seed.record(tx, listing.key, 'l08_watches', {'id': created})
            await audit(tx, created, 'service:catalog', 'register', 'Listing publication', 1)
            entry = await tx.fetchval("SELECT id FROM l08_audit WHERE resource_id=$1 AND action='register' ORDER BY id DESC LIMIT 1",
                                      created)
            await demo_seed.record(tx, listing.key, 'l08_audit', {'id': entry})
            async with demo_seed.events(tx, listing.key):
                await event(tx, demo_seed.REQUEST, 'watch-registered', created, 1)
            counts['created'] += 1
    return counts
