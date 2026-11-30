"""Deploy-applied directory profiles of the demo records, each offering only what its facts support.

The made-up customization brand's profile comes from the demo data file and offers customization only. Each real
business that services watches gets a profile worded from its public pages and offering maintenance only; every
screen that names it also says it is a demo profile with no tie to the business. A profile passes the same
contract a business's own profile write passes and is stored as that write stores its first revision, under that
profile's own lock, and each row is entered in the seed's ownership record. A profile the seed did not insert is
logged and never touched. Identity's sample business row is what makes it public: the directory shows a profile
only for an active official business, so it waits for Identity's seed and needs no handoff. The data file is read
in a worker thread outside any transaction, within the seed's time budget.
"""
import asyncio
from bt_runtime import demo_seed
from .routes import Profile

FIELDS = ('contact', 'visit_en', 'visit_ar', 'scope_en', 'scope_ar')
SCOPE = 'service-operations-directory'
SHOP_SET = 'demo'
VISIT_EN = '{}. Check the location and opening times with the business before you go.'
VISIT_AR = '{}. تأكد من الموقع وأوقات العمل مع المحل قبل الذهاب.'
SCOPE_EN = '{}. Taken from public pages. It is not an offer from the business.'
SCOPE_AR = '{}. المعلومات من صفحات عامة وليست عرضاً من المحل.'
# Public facts only. For each business: a public page, its area and its kind of business, in English and Arabic.
SHOPS = {
    'maisoncadrans': (
        'https://www.maisoncadrans.com/',
        ('Downtown Beirut, Achrafieh and Dbayeh', 'وسط بيروت والأشرفية وضبية'),
        ('Watch and jewellery retailer that takes service enquiries',
         'متجر ساعات ومجوهرات يستقبل استفسارات الصيانة')),
    'chronora': (
        'https://chronora.com/',
        ('Downtown Beirut', 'وسط بيروت'),
        ('Official Rolex and Tudor retailer and service centre', 'وكيل رسمي لرولكس وتيودور ومركز خدمة')),
    'yessayan': (
        'https://www.citizenwatch-global.com/support/network/index.html',
        ('Bourj Hammoud, also Tabaris in Beirut', 'برج حمود، وأيضاً التباريس في بيروت'),
        ('Citizen watch service company', 'شركة خدمة لساعات سيتيزن')),
    'cartieraishti': (
        'https://stores.cartier.com/fr_eu/lebanon/beirut/aishti-by-the-sea-shopping-mall',
        ('Antelias', 'أنطلياس'),
        ('Brand boutique with a watchmaking workshop, for Cartier pieces only',
         'بوتيك العلامة مع مشغل ساعات، لقطع كارتييه فقط')),
}


def profile(data: dict) -> Profile:
    return Profile(expected_revision=0, capabilities=['customization'], published=True,
                   **{name: data['brand'][name] for name in FIELDS})


def shop_profile(page: str, area: tuple[str, str], kind: tuple[str, str]) -> Profile:
    return Profile(expected_revision=0, capabilities=['maintenance'], published=True, contact=page,
                   visit_en=VISIT_EN.format(area[0]), visit_ar=VISIT_AR.format(area[1]),
                   scope_en=SCOPE_EN.format(kind[0]), scope_ar=SCOPE_AR.format(kind[1]))


async def store(tx, key: str, organization_id, body: Profile) -> str:
    row = {'organization_id': organization_id}
    # The profile write's own lock, without waiting: a write for this business now makes this step busy.
    if not await tx.fetchval('SELECT pg_try_advisory_xact_lock(hashtextextended($1,0))',
                             f'directory:{organization_id}'):
        raise demo_seed.Busy(SCOPE)
    if await demo_seed.owned(tx, 'directory_profiles', row, key):
        return 'kept'
    written = await tx.fetchval(
        '''INSERT INTO directory_profiles(organization_id,revision,capabilities,contact,visit_en,visit_ar,
        scope_en,scope_ar,published) VALUES($1,1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT DO NOTHING RETURNING organization_id''',
        organization_id, sorted(set(body.capabilities)), *(getattr(body, name) for name in FIELDS), body.published)
    if written is None:
        demo_seed.report(SCOPE, f'foreign {key}: the profile id is already in use')
        return 'foreign'
    await demo_seed.record(tx, key, 'directory_profiles', row)
    return 'created'


async def apply(settings):
    if not demo_seed.enabled():
        return {'skipped': 'switch'}
    data = await asyncio.get_running_loop().run_in_executor(None, demo_seed.customization)
    wanted = [(demo_seed.customization_key('directory'), demo_seed.customization_brand().id, profile(data))]
    wanted += [(demo_seed.demo_key(SHOP_SET, 'directory', item),
                demo_seed.seed_id(demo_seed.demo_key(SHOP_SET, 'business', item)), shop_profile(*facts))
               for item, facts in SHOPS.items()]
    counts = {'created': 0, 'kept': 0, 'foreign': 0}
    async with demo_seed.transaction(settings.database_url, SCOPE) as tx:
        for key, organization_id, body in wanted:
            counts[await store(tx, key, organization_id, body)] += 1
    return counts
