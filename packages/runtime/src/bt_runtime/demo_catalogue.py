"""The demo set's published sample catalogue: the watches, their sellers and the made-up staff who list them.

Every watch is a real brand and model described with public facts only, at a demo price, with one openly
licensed photo from demo/catalogue-images.json. A watch listed by a real business's demo profile is only shown
under that profile, with its "Demo profile, not affiliated" note: it never claims the business stocks, sells or
vouches for it. The private watches belong to the set's private sample seller.

Catalog seeds each watch as a draft, attaches its photo and publishes it once Orders has registered its physical
watch, with the fee terms of the current usd-v2 schedule. Orders registers each watch from this same list.
"""

# The made-up staff who keep each selling profile's stock, besides Dana Khalil (Boutique961) and Maya Haddad
# (Maison Cadrans), by role key item, made-up name and business key item. Like every sample account they have
# no password and no sign-in path.
SELLING_STAFF = {
    'demo': (
        ('chronora-staff', 'Serge Aoun', 'chronora'),
        ('avant-staff', 'Nour Haidar', 'avant'),
        ('atamian-staff', 'Tarek Saliba', 'atamian'),
        ('chronaq-staff', 'Rita Frem', 'chronaq'),
        ('tedoro-staff', 'Jad Karam', 'tedoro'),
        ('tabbah-staff', 'Mira Abi Nader', 'maisontabbah'),
        ('mouawad-staff', 'Hadi Sfeir', 'mouawad'),
    ),
    'click-test': (),
}
# Which staff role lists each selling profile's watches.
LISTERS = {
    'demo': {'boutique961': 'sales-staff', 'maisoncadrans': 'service-staff',
             **{item: role for role, _name, item in SELLING_STAFF['demo']}},
    'click-test': {},
}
# How each way to buy is published: the listing's sale mode, and the watch's sale mode at Orders.
WAYS = {'buy-now': ('fixed_price', 'fixed'), 'offer': ('offer', 'seller_base')}
CATALOGUE_SET = 'demo'

# One entry per watch, from demo/catalogue-watches.json: item, photo (asset id), brand, model, reference,
# size_mm, movement, year, price_usd, condition, wear, included, seller (a LISTERS key or 'private'), way, location.
WATCHES: tuple[dict, ...] = ()


def listed(sample_set: str) -> list[str]:
    """The selling profiles (LISTERS keys) the set's catalogue has watches for, sorted: only their staff are
    created, and only they get a handoff."""
    if sample_set != CATALOGUE_SET:
        return []
    return sorted({watch['seller'] for watch in WATCHES if watch['seller'] != 'private'})
