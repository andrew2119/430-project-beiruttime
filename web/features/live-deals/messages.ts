import type { Locale } from '@/lib/i18n';
import { money } from '@/features/pricing/money';
import { businessLabel } from '@/shell/business-name';
import type { WatchDetail } from '@contracts/contracts-catalog/discovery';
import { paths, type Get, type OrderFact } from './sources';
import type { Deal } from './tracking';

/** The made-up first names of the demo seed's sample people, by their fixed seed ids. Anyone else
 * stays "a buyer": no read this tab may make names them. */
const PEOPLE: Record<string, Record<Locale, string>> = {
  'f45cd555-8b5c-5a27-905c-1fd480191ca6': { en: 'Karim', ar: 'كريم' },
  'b8151b1f-a571-55cf-9b20-0d266c309882': { en: 'Lina', ar: 'لينا' },
  '3d387941-eb86-5b5a-b38f-cfabec73de8b': { en: 'Ziad', ar: 'زياد' },
  '27fe364e-a31a-5e87-bd1b-5849dd4a217c': { en: 'Elie', ar: 'إيلي' },
  '5068845e-5c35-53e6-9566-86d5879e69b0': { en: 'Rania', ar: 'رانيا' },
  '9489caa0-ab50-5674-bd38-dd896d3d5f72': { en: 'Fadi', ar: 'فادي' },
  'a6c02e3d-e284-5a6d-a44e-1a5ec9a1b303': { en: 'Hiba', ar: 'هبة' },
  '2b35cdec-1c4c-5196-a772-b7db3c3e7400': { en: 'Joelle', ar: 'جويل' },
};

/** Where the button goes, as a path without the language; a function when it has to ask first. */
export type Popup = { title: string; description: string; action: string; href: string | (() => Promise<string>) };

type Shown = { name: string | null; seller: string | null; business: string | null };
const NOTHING: Shown = { name: null, seller: null, business: null };
/** Keeps a name, an amount or a Latin watch name in its own direction inside an Arabic line. */
const apart = (text: string) => `\u2068${text}\u2069`;
const quiet = async <T,>(work: () => Promise<T>): Promise<T | null> => { try { return await work(); } catch { return null; } };

const COPY = {
  en: {
    buyer: 'A buyer', seller: 'The seller', watch: 'watch',
    soldBy: (name: string) => `Seller: ${name}.`, yourBusiness: (name: string) => `Business: ${name}.`,
    openOffers: 'Open offers', openReservation: 'Open reservation', openPayment: 'Open payment', openWatch: 'Open watch', openInbox: 'Open inbox', openUpdate: 'Open update',
    offerTitle: (who: string, amount: string, watch: string) => `${who} wants to make a deal: ${amount} offer on your ${watch}`,
    offerNext: 'Accept or decline it in your offers.',
    accepted: (who: string) => `${who} accepted your offer`,
    declined: (who: string) => `${who} declined your offer`,
    countered: (who: string) => `${who} sent you a counter price`,
    counterNext: 'Accept or decline it in your offers before it ends.',
    answered: (amount: string, watch: string) => `${amount} for the ${watch}.`,
    soldTo: (who: string, watch: string) => `${who} reserved your ${watch}`,
    reservedNow: (watch: string) => `Your ${watch} was just reserved`,
    follow: 'Open the reservation to follow the payment.',
    stockNext: 'A buyer is holding it now.',
    held: (watch: string) => `The ${watch} was reserved for you`,
    review: 'Open the reservation to see where it stands.',
    pay: (watch: string) => `Payment was requested for the ${watch}`,
    payNext: 'Open it to see where it stands. Payments here are simulated. No money moves.',
    outbid: (watch: string) => `You have been outbid on the ${watch}`,
    outbidNext: 'Open the watch to see the latest bid.',
    caseTitle: 'Your case has an update', caseNext: 'Open it to read the latest step.',
    job: 'A customer chose your business for watch care', jobNext: 'The request is in your inbox.',
    inspection: {
      passed: (watch: string) => `Independent inspection passed for your ${watch}`,
      failed: (watch: string) => `Independent inspection failed for your ${watch}`,
      inconclusive: (watch: string) => `Independent inspection was inconclusive for your ${watch}`,
    },
    inspectionNext: 'The watch page now shows this result.',
  },
  ar: {
    buyer: 'أحد المشترين', seller: 'البائع', watch: 'ساعة',
    soldBy: (name: string) => `البائع: ${name}.`, yourBusiness: (name: string) => `النشاط: ${name}.`,
    openOffers: 'فتح العروض', openReservation: 'فتح الحجز', openPayment: 'فتح الدفع', openWatch: 'فتح الساعة', openInbox: 'فتح الوارد', openUpdate: 'فتح التحديث',
    offerTitle: (who: string, amount: string, watch: string) => `طلب صفقة من ${who}: عرض بقيمة ${amount} على ساعتك ${watch}`,
    offerNext: 'يمكنك قبوله أو رفضه من صفحة العروض.',
    accepted: (who: string) => `قبول لعرضك من ${who}`,
    declined: (who: string) => `رفض لعرضك من ${who}`,
    countered: (who: string) => `سعر مقابل لعرضك من ${who}`,
    counterNext: 'يمكنك قبوله أو رفضه من صفحة العروض قبل انتهاء مدته.',
    answered: (amount: string, watch: string) => `${amount} مقابل ${watch}.`,
    soldTo: (who: string, watch: string) => `حجز جديد من ${who} على ساعتك ${watch}`,
    reservedNow: (watch: string) => `تم للتو حجز ساعتك ${watch}`,
    follow: 'افتح الحجز لمتابعة الدفع.',
    stockNext: 'هي محجوزة الآن لأحد المشترين.',
    held: (watch: string) => `تم حجز ${watch} لك`,
    review: 'افتح الحجز لترى وضعه الحالي.',
    pay: (watch: string) => `طُلب الدفع لساعة ${watch}`,
    payNext: 'افتحه لترى وضعه الحالي. الدفع هنا تجريبي، ولا ينتقل أي مال.',
    outbid: (watch: string) => `تجاوز مشترٍ آخر مزايدتك على ${watch}`,
    outbidNext: 'افتح الساعة لترى آخر مزايدة.',
    caseTitle: 'هناك تحديث على قضيتك', caseNext: 'افتحه لقراءة آخر خطوة.',
    job: 'اختار أحد العملاء نشاطك للعناية بساعة', jobNext: 'تجد الطلب في صندوق الوارد.',
    inspection: {
      passed: (watch: string) => `نجحت ساعتك ${watch} في الفحص المستقل`,
      failed: (watch: string) => `لم تنجح ساعتك ${watch} في الفحص المستقل`,
      inconclusive: (watch: string) => `لم يحسم الفحص المستقل نتيجة ساعتك ${watch}`,
    },
    inspectionNext: 'تظهر هذه النتيجة الآن على صفحة الساعة.',
  },
} as const;

/** Where the notice service sends a case: the buyer's cases, a seller's own verification, or the
 * reviewer's queue. Anything else opens the inbox. */
const CASE_PAGES: ReadonlySet<string> = new Set(['/buyer', '/seller/verification', '/operations/verification']);

/** Writes the pop-up for one deal from the real records. A record that cannot be read leaves its
 * plain word in place; nothing is made up. */
export async function popupFor(deal: Deal, locale: Locale, get: Get): Promise<Popup> {
  const copy = COPY[locale];
  const inside = (text: string) => (locale === 'ar' ? apart(text) : text);
  const person = (id: string) => (PEOPLE[id] ? inside(PEOPLE[id][locale]) : copy.buyer);
  const shown = async (listingId: string | null): Promise<Shown> => {
    const watch = listingId ? await quiet(() => get<WatchDetail>(paths.watch(listingId))) : null;
    if (!watch) return NOTHING;
    const { display_name: seller, kind } = watch.seller;
    return { name: `${watch.brand} ${watch.model}`.trim(), seller, business: kind === 'private' ? null : seller };
  };
  const named = (watch: Shown) => (watch.name ? inside(watch.name) : copy.watch);
  /** A business is named in the line under the title, where a real one always carries its note. */
  const naming = (line: (name: string) => string, business: string | null) => (business ? line(inside(businessLabel(business, locale))) : null);
  const lines = (...parts: (string | null)[]) => parts.filter(Boolean).join(' ');
  const watchPage = (listingId: string) => `/watches/${encodeURIComponent(listingId)}`;
  const orderPage = (orderId: string) => `/checkout/${encodeURIComponent(orderId)}`;

  switch (deal.kind) {
    case 'offer-made': {
      const { offer } = deal, watch = await shown(offer.listing_id);
      return {
        title: copy.offerTitle(person(offer.buyer_id), inside(money(offer.quote.price_minor, 'USD', locale)), named(watch)),
        description: lines(naming(copy.yourBusiness, watch.business), copy.offerNext), action: copy.openOffers,
        href: offer.organization_id ? `/offers?organization_id=${encodeURIComponent(offer.organization_id)}` : '/offers',
      };
    }
    case 'offer-answered': {
      const { offer, accepted, countered } = deal, watch = await shown(offer.listing_id);
      const who = watch.business ?? PEOPLE[offer.seller_id]?.[locale] ?? watch.seller;
      if (countered) return {
        title: copy.countered(who ? inside(who) : copy.seller),
        description: lines(copy.answered(inside(money(offer.counter_minor ?? offer.quote.price_minor, 'USD', locale)), named(watch)),
          naming(copy.soldBy, watch.business), copy.counterNext),
        action: copy.openOffers, href: '/offers',
      };
      const order = accepted ? offer.order_id : null;
      return {
        title: (accepted ? copy.accepted : copy.declined)(who ? inside(who) : copy.seller),
        description: lines(copy.answered(inside(money(offer.quote.price_minor, 'USD', locale)), named(watch)), naming(copy.soldBy, watch.business)),
        action: order ? copy.openReservation : copy.openOffers, href: order ? orderPage(order) : '/offers',
      };
    }
    case 'watch-reserved': {
      const { listingId, order } = deal, watch = await shown(listingId);
      if (order) return {
        title: copy.soldTo(person(order.buyerId), named(watch)), description: copy.follow,
        action: copy.openReservation, href: orderPage(order.id),
      };
      return {
        title: copy.reservedNow(named(watch)), description: lines(naming(copy.yourBusiness, watch.business), copy.stockNext),
        action: copy.openWatch, href: watchPage(listingId),
      };
    }
    case 'job': {
      const business = await quiet(async () => (await get<{ items: { id: string; public_name: string }[] }>(paths.businesses)).items
        .find(item => item.id === deal.businessId)?.public_name ?? null);
      return { title: copy.job, description: lines(naming(copy.yourBusiness, business), copy.jobNext), action: copy.openInbox, href: '/inbox' };
    }
    case 'inspection': {
      const watch = await shown(deal.listingId);
      return { title: copy.inspection[deal.result](named(watch)), description: copy.inspectionNext, action: copy.openWatch, href: watchPage(deal.listingId) };
    }
    case 'notice': {
      const { notice } = deal, id = notice.resource_id;
      if (notice.kind === 'outbid') {
        const listingId = (await quiet(() => get<{ listing_id: string }>(paths.auction(id))))?.listing_id ?? null;
        const watch = await shown(listingId);
        return {
          title: copy.outbid(named(watch)), description: lines(copy.outbidNext, naming(copy.soldBy, watch.business)),
          action: listingId ? copy.openWatch : copy.openInbox, href: listingId ? watchPage(listingId) : '/inbox',
        };
      }
      if (notice.kind === 'reservation_ready' || notice.kind === 'payment_required') {
        const order = await quiet(async () => (await get<{ order: OrderFact }>(`${paths.orders}/${encodeURIComponent(id)}`)).order);
        const watch = await shown(order?.listing_id ?? null);
        const paying = notice.kind === 'payment_required';
        return {
          title: (paying ? copy.pay : copy.held)(named(watch)),
          description: lines(paying ? copy.payNext : copy.review, naming(copy.soldBy, watch.business)),
          action: paying ? copy.openPayment : copy.openReservation, href: orderPage(id),
        };
      }
      return {
        title: copy.caseTitle, description: copy.caseNext, action: copy.openUpdate,
        href: async () => {
          const answer = await quiet(() => get<{ url: string }>(`${paths.inbox}/${encodeURIComponent(notice.id)}/destination`));
          return answer && CASE_PAGES.has(answer.url) ? answer.url : '/inbox';
        },
      };
    }
  }
}
