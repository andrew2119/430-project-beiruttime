"""The demo set's published sample catalogue: the watches, their sellers and the made-up staff who list them.

Every watch is a real brand and model described with public facts only, at a demo price, with one openly
licensed photo from demo/catalogue-images.json. A watch listed by a real business's demo profile is only shown
under that profile, with its "Demo profile, not affiliated" note: it never claims the business stocks, sells or
vouches for it. The private watches belong to the set's private sample seller.

Catalog seeds each watch as a draft, attaches its photo and publishes it once Orders has registered its physical
watch, with the fee terms of the current usd-v2 schedule. Orders registers each watch from this same list.
An auction watch is then committed to its auction by Orders, once Catalog shows it published, and opened by
Auction, once Orders shows it committed, to end at its slot in AUCTION_ENDS with no reserve.
"""
from datetime import datetime, timedelta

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
WAYS = {'buy-now': ('fixed_price', 'fixed'), 'offer': ('offer', 'seller_base'), 'auction': ('auction', 'auction')}
CATALOGUE_SET = 'demo'

# One entry per watch, from demo/catalogue-watches.json: item, photo (asset id), brand, model, reference,
# size_mm, movement, year, price_usd, condition, wear, included, seller (a LISTERS key or 'private'), way, location.
WATCHES: tuple[dict, ...] = ()


# When each auction ends, Beirut time, in the order its watch appears in WATCHES: Tuesday 1 December 2026, from
# 09:00 every 45 minutes.
AUCTION_ENDS = tuple(datetime.fromisoformat('2026-12-01T09:00:00+02:00') + timedelta(minutes=45 * slot)
                     for slot in range(12))
# Each auction opens at its watch's demo price, with no reserve, and takes bids in these steps (US cents): from
# zero $10, from $1,000 $25, from $5,000 $100, from $20,000 $250 and from $100,000 $1,000.
AUCTION_BANDS = ((0, 1000), (100000, 2500), (500000, 10000), (2000000, 25000), (10000000, 100000))
# An auction watch is seeded only while at least this long remains before its end, so no step starts on an
# auction that could not open in time; one already seeded is left as it is.
AUCTION_LEAD = timedelta(minutes=30)


def auction_ends() -> dict[str, datetime]:
    """Each auction watch's end, by item. ValueError when WATCHES has more auction watches than AUCTION_ENDS."""
    items = [watch['item'] for watch in WATCHES if watch['way'] == 'auction']
    if len(items) > len(AUCTION_ENDS):
        raise ValueError('More catalogue auctions than auction end times')
    return dict(zip(items, AUCTION_ENDS))


def open_for_seeding(watch: dict, now: datetime) -> bool:
    """False only for an auction watch whose end is less than AUCTION_LEAD after `now`."""
    return watch['way'] != 'auction' or auction_ends()[watch['item']] - AUCTION_LEAD > now


def listed(sample_set: str) -> list[str]:
    """The selling profiles (LISTERS keys) the set's catalogue has watches for, sorted: only their staff are
    created, and only they get a handoff."""
    if sample_set != CATALOGUE_SET:
        return []
    return sorted({watch['seller'] for watch in WATCHES if watch['seller'] != 'private'})
