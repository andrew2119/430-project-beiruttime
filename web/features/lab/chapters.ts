import type { Bilingual, LabChapter } from './types';

/** The pitch on the presenter's start screen: one plain sentence for someone who knows nothing about the business. */
export const labPitch: Bilingual = {
  en: 'This is a marketplace for watches where nobody has to take anyone’s word: every seller, watch, payment and repair is checked and written down.',
  ar: 'هذا سوق للساعات لا يحتاج فيه أحد إلى تصديق كلام غيره: كل بائع وكل ساعة وكل دفعة وكل إصلاح يُفحص ويُسجَّل.',
};

/** The story in seven chapters, every step in exactly one, in tour order. */
export const labChapters: readonly LabChapter[] = [
  {
    id: 'sell',
    title: { en: 'Someone wants to sell', ar: 'شخص يريد أن يبيع' },
    why: { en: 'Anyone can say they own a watch, so our staff check the seller is a real person first.', ar: 'يستطيع أي شخص أن يقول إنه يملك ساعة، لذلك يتأكد موظفونا أولًا أن البائع شخص حقيقي.' },
    stepIds: ['seller-applies', 'operator-approves-seller', 'seller-sees-approval'],
  },
  {
    id: 'shop',
    title: { en: 'Someone shops', ar: 'شخص يتسوّق' },
    why: { en: 'A buyer cannot touch the watch, so an expert check shows them it is real.', ar: 'لا يستطيع المشتري لمس الساعة، فيُظهر لها فحص الخبير أنها حقيقية.' },
    stepIds: ['browse-watches', 'watch-page'],
  },
  {
    id: 'buy',
    title: { en: 'Buying it', ar: 'شراء الساعة' },
    why: { en: 'Three ways to buy: bid in an auction, press Buy now and pay with a practice payment, or make an offer to a shop.', ar: 'ثلاث طرق للشراء: المزايدة في مزاد، أو «اشترِ الآن» مع دفع تجريبي، أو تقديم عرض إلى متجر.' },
    stepIds: ['auction-bid', 'auction-outbid', 'auction-outbid-notice', 'buy-now', 'simulated-payment', 'shop-sees-order', 'make-offer', 'dealer-answers', 'live-deal-popup'],
  },
  {
    id: 'design',
    title: { en: 'Make it yours', ar: 'اجعلها لك' },
    why: { en: 'A buyer can design their own watch and turn it around in 3D before asking for it.', ar: 'يستطيع المشتري تصميم ساعته وتدويرها بالأبعاد الثلاثة قبل أن يطلبها.' },
    stepIds: ['personalize-options', 'personalize-3d'],
  },
  {
    id: 'after',
    title: { en: 'After you buy', ar: 'بعد الشراء' },
    why: { en: 'Watches need repairs. Every step is written down, and a second person checks the work.', ar: 'تحتاج الساعات إلى إصلاح. تُكتب كل خطوة، ويفحص شخص ثانٍ العمل.' },
    stepIds: ['care-request', 'business-job-work', 'business-job-quality', 'care-history'],
  },
  {
    id: 'honest',
    title: { en: 'Keeping the site honest', ar: 'الحفاظ على أمانة الموقع' },
    why: { en: 'Our own people inspect watches, look into auction problems and handle reported listings, so fakes and tricks get caught.', ar: 'يفحص أشخاصنا الساعات وينظرون في مشكلات المزادات ويعالجون الإعلانات المُبلَّغ عنها، فيُكشف التقليد والحيل.' },
    stepIds: ['inspections', 'auction-exceptions', 'report-listing', 'operator-handles-report', 'inbox', 'settings'],
  },
  {
    id: 'brand',
    title: { en: 'A one-off watch from the brand', ar: 'ساعة فريدة من العلامة' },
    why: { en: 'The brand itself checks the request, quotes a price, and the buyer says yes; then our staff and the brand both sign it off.', ar: 'تفحص العلامة نفسها الطلب وتقدّم سعرًا ويوافق المشتري؛ ثم يوقّع موظفونا والعلامة على ذلك.' },
    stepIds: ['buyer-sends-brand-request', 'staff-chooses-brand-people', 'staff-assesses-brand-request', 'staff-sends-brand-quote', 'buyer-accepts-brand-quote', 'operator-issues-brand-grant', 'brand-approves-request'],
  },
];

const press = (en: string, ar: string): Bilingual => ({ en, ar });

/** The exact label of the ONE button to press on the page, as the page shows it. A step that is
 * only looking has none. */
export const pressLabels: Readonly<Record<string, Bilingual>> = {
  'seller-applies': press('Submit for private review', 'إرسال للمراجعة الخاصة'),
  'operator-approves-seller': press('Save record', 'حفظ السجل'),
  'browse-watches': press('Explore watches', 'استعرض الساعات'),
  'auction-bid': press('Place bid', 'تقديم مزايدة'),
  'auction-outbid': press('Place bid', 'تقديم مزايدة'),
  'buy-now': press('Reserve this watch', 'احجز هذه الساعة'),
  'simulated-payment': press('Complete the payment (simulated)', 'أكمل الدفع (تجريبي)'),
  'make-offer': press('Send this offer', 'إرسال هذا العرض'),
  'dealer-answers': press('Accept this offer', 'قبول هذا العرض'),
  'live-deal-popup': press('Reserve this watch', 'احجز هذه الساعة'),
  'personalize-options': press('Save my choices', 'احفظ اختياراتي'),
  'personalize-3d': press('See it in 3D', 'شاهدها بالأبعاد الثلاثة'),
  'care-request': press('Pay now', 'ادفع الآن'),
  'business-job-work': press('Record step', 'تسجيل الخطوة'),
  'inspections': press('Record inspection result', 'تسجيل نتيجة الفحص'),
  'report-listing': press('Submit report', 'إرسال البلاغ'),
  'operator-handles-report': press('Save decision', 'احفظ القرار'),
  'buyer-sends-brand-request': press('Send the reviewed request', 'إرسال الطلب بعد مراجعته'),
  'staff-chooses-brand-people': press('Save these people', 'احفظ هؤلاء الأشخاص'),
  'staff-assesses-brand-request': press('Record assessment', 'تسجيل التقييم'),
  'staff-sends-brand-quote': press('Send a quote', 'إرسال عرض سعر'),
  'buyer-accepts-brand-quote': press('Accept exact lines and terms', 'قبول البنود والشروط الدقيقة'),
  'operator-issues-brand-grant': press('Issue grant', 'أصدر الإذن'),
  'brand-approves-request': press('Approve current scope', 'الموافقة على النطاق الحالي'),
};
