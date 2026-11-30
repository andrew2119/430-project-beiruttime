"""Deploy-applied directory profile of the made-up customization brand, from the demo data file.

The profile passes the same contract a brand's own profile write passes and is stored as that write stores its
first revision (published, offering customization only), under the profile's own lock, and the row is entered in
the seed's ownership record. A profile the seed did not insert is logged and never touched. Identity's sample
business row is what makes it public: the directory shows a profile only for an active official business, so it
waits for Identity's seed and needs no handoff. The data file is read in a worker thread outside any
transaction, within the seed's time budget.
"""
import asyncio
from bt_runtime import demo_seed
from .routes import Profile

FIELDS = ('contact', 'visit_en', 'visit_ar', 'scope_en', 'scope_ar')


def profile(data: dict) -> Profile:
    return Profile(expected_revision=0, capabilities=['customization'], published=True,
                   **{name: data['brand'][name] for name in FIELDS})


async def apply(settings):
    if not demo_seed.enabled():
        return {'skipped': 'switch'}
    data = await asyncio.get_running_loop().run_in_executor(None, demo_seed.customization)
    body, brand = profile(data), demo_seed.customization_brand()
    key, row = demo_seed.customization_key('directory'), {'organization_id': brand.id}
    async with demo_seed.transaction(settings.database_url, 'service-operations-directory') as tx:
        # The profile write's own lock, without waiting: a write for this brand now makes this step busy.
        if not await tx.fetchval('SELECT pg_try_advisory_xact_lock(hashtextextended($1,0))', f'directory:{brand.id}'):
            raise demo_seed.Busy('service-operations-directory')
        if await demo_seed.owned(tx, 'directory_profiles', row, key):
            return {'created': 0, 'kept': 1, 'foreign': 0}
        written = await tx.fetchval(
            '''INSERT INTO directory_profiles(organization_id,revision,capabilities,contact,visit_en,visit_ar,
            scope_en,scope_ar,published) VALUES($1,1,$2,$3,$4,$5,$6,$7,$8)
            ON CONFLICT DO NOTHING RETURNING organization_id''',
            brand.id, sorted(set(body.capabilities)), *(getattr(body, name) for name in FIELDS), body.published)
        if written is None:
            demo_seed.report('service-operations-directory', f'foreign {key}: the profile id is already in use')
            return {'created': 0, 'kept': 0, 'foreign': 1}
        await demo_seed.record(tx, key, 'directory_profiles', row)
    return {'created': 1, 'kept': 0, 'foreign': 0}
