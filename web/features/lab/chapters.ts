import type { Bilingual, LabChapter } from './types';

/** The one sentence the presenter's start screen opens with. */
export const labPitch: Bilingual = {
  en: 'Beirut Time is a marketplace where people buy and sell watches they can trust: every seller is checked, every watch is inspected, and every repair is recorded.',
  ar: 'بيروت تايم سوق لبيع الساعات وشرائها بثقة: كل بائع يُفحص، وكل ساعة تُعاين، وكل إصلاح يُسجَّل.',
};

/** The story's seven chapters, in tour order; each step belongs to exactly one. */
export const labChapters: readonly LabChapter[] = [
  { id: 'sell', title: { en: 'Someone wants to sell', ar: 'شخص يريد البيع' },
    why: { en: 'Staff check that a seller is real before anyone can buy from them.', ar: 'يتحقق الموظفون من أن البائع حقيقي قبل أن يشتري أحد منه.' },
    stepIds: ['seller-applies', 'operator-approves-seller', 'seller-sees-approval'] },
  { id: 'shop', title: { en: 'Someone shops', ar: 'شخص يتسوّق' },
    why: { en: 'An expert check shows the buyer that the watch is real.', ar: 'يُظهر فحص الخبير للمشتري أن الساعة أصلية.' },
    stepIds: ['browse-watches', 'watch-page'] },
  { id: 'buy', title: { en: 'Buying it', ar: 'الشراء' },
    why: { en: 'A watch can be won at auction, bought at once with Buy Now (practice payment), or bought by making an offer to a shop.', ar: 'يمكن ربح الساعة في مزاد، أو شراؤها فوراً بزر «اشترِ الآن» (دفع تجريبي)، أو بتقديم عرض إلى متجر.' },
    stepIds: ['auction-bid', 'auction-outbid', 'auction-outbid-notice', 'buy-now', 'simulated-payment', 'shop-sees-order', 'make-offer', 'dealer-answers', 'live-deal-popup'] },
  { id: 'personalize', title: { en: 'Make it yours', ar: 'اجعلها لك' },
    why: { en: 'The buyer designs their own watch and turns it around in 3D.', ar: 'يصمّم المشتري ساعته بنفسه ويديرها بالأبعاد الثلاثة.' },
    stepIds: ['personalize-options', 'personalize-3d'] },
  { id: 'care', title: { en: 'After you buy', ar: 'بعد الشراء' },
    why: { en: 'Repairs are requested here, every step is recorded, and a second person checks the work.', ar: 'تُطلب الإصلاحات هنا، ويُسجَّل كل ما يجري، ويراجع شخص ثانٍ العمل.' },
    stepIds: ['care-request', 'business-job-work', 'business-job-quality', 'care-history'] },
  { id: 'honest', title: { en: 'Keeping the site honest', ar: 'إبقاء الموقع نزيهاً' },
    why: { en: 'Inspections, auction problems and reported listings are handled by the team, and the buyer hears back in the inbox.', ar: 'يتولى الفريق الفحوص ومشكلات المزادات والإعلانات المبلَّغ عنها، ويصل الرد إلى المشتري في صندوق الوارد.' },
    stepIds: ['inspections', 'auction-exceptions', 'report-listing', 'operator-handles-report', 'inbox', 'settings'] },
  { id: 'brand', title: { en: 'A one-off watch from the brand', ar: 'ساعة فريدة من العلامة التجارية' },
    why: { en: 'The brand checks the request, quotes a price, the buyer accepts, and staff and the brand sign it off.', ar: 'تراجع العلامة التجارية الطلب وتقدّم سعراً، ويقبله المشتري، ثم يعتمده الموظفون والعلامة.' },
    stepIds: ['buyer-sends-brand-request', 'staff-chooses-brand-people', 'staff-assesses-brand-request', 'staff-sends-brand-quote', 'buyer-accepts-brand-quote', 'operator-issues-brand-grant', 'brand-approves-request'] },
];
