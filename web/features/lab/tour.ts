import { guest, type LabStep, type ReviewItem, type SampleSeat } from './types';
import { tourIds } from './tour-ids';
import type { StoryRun } from './run';
import { pressLabels } from './chapters';
import { happeningLines } from './happening-lines';

/** The people and records a tour uses. With no run kept they are the shared demo set's; with a story
 * run kept, the buyer, seller, second buyer and shop staff are the run's own people, and the steps that
 * name a record open the run's own. The operator is the site's own and the brand approver is shared. */
function context(run: StoryRun | null) {
  const set = run?.set ?? 'demo';
  const seat = (role: SampleSeat['role'], own = true): SampleSeat => ({ set: own ? set : 'demo', role });
  return {
    id: { ...tourIds, ...(run?.ids ?? {}) },
    buyer: seat('buyer'),
    seller: seat('seller'),
    staff: seat('staff'),
    rival: seat('rival'),
    operator: seat('operator', false),
    // The demo brand's approver, Rami Haddad: a different person from the sample staff, who assesses the request.
    approver: seat('approver', false),
    // The demo brand's own assessor, Nadim Azar: a member of the brand, which the run's shop staff are not.
    assessor: seat('brand-staff', false),
  };
}

/** The "How to try it" tour, in story order: one step per screen. */
function baseStepsFor(run: StoryRun | null): readonly LabStep[] {
  const { id, buyer, seller, staff, rival, operator, approver, assessor } = context(run);
  return [
  {
    id: 'seller-applies',
    title: { en: 'Apply as a private seller', ar: 'قدّم طلبك كبائع خاص' },
    line: { en: 'As the seller, open your seller check and fill in the five required boxes: Made-up identity name, Contact reference and Made-up payout reference (it must start with DEMO- and then have at least four letters, digits or hyphens, such as DEMO-RECIPIENT), then a made-up text file under each of Made-up identity proof (.txt) and Made-up proof that you have the watch (.txt), each starting with DEMO:. Press Submit for private review. You should see it waiting for review.', ar: 'بصفتك البائع، افتح صفحة التحقق واملأ الخانات الخمس المطلوبة: «اسم هوية مختلَق» و«مرجع التواصل» و«مرجع دفع مختلَق» (يجب أن يبدأ بـ DEMO- ثم أربعة أحرف أو أرقام أو شرطات على الأقل، مثل DEMO-RECIPIENT)، ثم ملفاً نصياً مختلَقاً تحت كل من «إثبات هوية مختلَق (.txt)» و«إثبات مختلَق لحيازة الساعة (.txt)»، على أن يبدأ كل منهما بـ DEMO:. ثم اضغط «إرسال للمراجعة الخاصة». سترى أنه بانتظار المراجعة.' },
    sample: seller,
    path: '/seller/verification',
    done: { kind: 'route', path: '/seller/verification' },
  },
  {
    id: 'operator-approves-seller',
    title: { en: 'Approve the seller', ar: 'وافق على البائع' },
    line: { en: 'As the operator, open the seller checks and scroll down to Assign independent reviewer. Choose the new application under Application (they wait oldest first, so yours is the last one; each shows the applicant\u2019s name, the day and the time it was sent) and a Reviewer, type a Reason for this decision of at least 5 characters, and save the record. Then press Open review on the application. Under Decision choose Approved, type a Reason for this decision of at least 5 characters, and submit it.', ar: 'بصفتك المشرف، افتح طلبات البائعين ومرّر إلى «تعيين مراجع مستقل». اختر الطلب الجديد تحت «الطلب» (تنتظر الطلبات الأقدم أولاً، فطلبك هو الأخير؛ ويظهر لكل طلب اسم المتقدم واليوم والوقت الذي أُرسل فيه) ومراجعاً تحت «المراجع»، واكتب «سبب هذا القرار» في خمسة أحرف على الأقل، واحفظ السجل. ثم اضغط «فتح المراجعة» على الطلب. تحت «القرار» اختر «مقبول»، واكتب «سبب هذا القرار» في خمسة أحرف على الأقل، ثم أرسله.' },
    sample: operator,
    path: '/operations/verification',
    done: { kind: 'action', action: 'decision-recorded' },
  },
  {
    id: 'seller-sees-approval',
    title: { en: 'See the approval', ar: 'شاهد الموافقة' },
    line: { en: 'Back as the seller, reload your seller check. You should see Approved and the reviewer’s note.', ar: 'عد إلى حساب البائع وأعد تحميل صفحة التحقق. سترى أن الطلب مقبول مع ملاحظة المراجع.' },
    sample: seller,
    path: '/seller/verification',
    done: { kind: 'route', path: '/seller/verification' },
  },
  {
    id: 'browse-watches',
    title: { en: 'Browse the watches', ar: 'تصفّح الساعات' },
    line: { en: 'As a guest (no sign-in needed), type a search, open More filters to set Minimum price (USD) and Maximum price (USD), and pick an order under Sort by. The list changes only when you press Explore watches (on a phone, Show watches) or Enter in the search box. Then you should see the watches change.', ar: 'كزائر (دون تسجيل الدخول)، اكتب كلمة بحث، وافتح «فلاتر إضافية» لتضبط «السعر الأدنى» و«السعر الأقصى»، واختر ترتيباً من «الترتيب». لا تتغير القائمة إلا بعد أن تضغط «استعرض الساعات» (وعلى الهاتف «اعرض الساعات») أو Enter في خانة البحث. عندها سترى الساعات تتغير.' },
    sample: guest,
    path: '/watches',
    done: { kind: 'route', path: '/watches' },
  },
  {
    id: 'watch-page',
    title: { en: 'Open a watch and its inspection', ar: 'افتح ساعة واطّلع على فحصها' },
    line: { en: 'As the buyer, open the watch. You should see its photos, price, seller and the inspection result.', ar: 'بصفتك المشتري، افتح صفحة الساعة. سترى صورها وسعرها والبائع ونتيجة الفحص.' },
    sample: buyer,
    path: `/watches/${id.inspectedWatch}`,
    done: { kind: 'route', path: `/watches/${id.inspectedWatch}` },
  },
  {
    id: 'auction-bid',
    title: { en: 'Bid in an auction', ar: 'زايد في مزاد' },
    line: { en: 'As the buyer, enter a bid at or above the minimum, press Review exact fees, tick I reviewed this fee preview and current rules. and press Place bid. You should see that you are the highest bidder. Once there are more than three bids, open Show all bids under them to see the whole history.', ar: 'بصفتك المشتري، أدخل مزايدة تساوي الحد الأدنى أو أكثر، واضغط «مراجعة الرسوم الدقيقة»، وعلّم «راجعت الرسوم والقواعد الحالية.»، ثم اضغط «تقديم مزايدة». سترى أنك صاحب أعلى مزايدة. عندما تزيد المزايدات على ثلاث، افتح «عرض كل المزايدات» تحتها لرؤية السجل كله.' },
    sample: buyer,
    path: `/watches/${id.auctionWatch}`,
    done: { kind: 'action', action: 'bid-placed' },
  },
  {
    id: 'auction-outbid',
    title: { en: 'Outbid as a second buyer', ar: 'زايد بسعر أعلى كمشترٍ ثانٍ' },
    line: { en: 'As the second buyer, enter a higher bid on the same watch, press Review exact fees, tick I reviewed this fee preview and current rules. and press Place bid. You should become the highest bidder.', ar: 'بصفتك المشتري الثاني، أدخل مزايدة أعلى على الساعة نفسها، واضغط «مراجعة الرسوم الدقيقة»، وعلّم «راجعت الرسوم والقواعد الحالية.»، ثم اضغط «تقديم مزايدة». ستصبح صاحب أعلى مزايدة.' },
    sample: rival,
    path: `/watches/${id.auctionWatch}`,
    done: { kind: 'action', action: 'bid-placed' },
  },
  {
    id: 'auction-outbid-notice',
    title: { en: 'See the outbid notice', ar: 'شاهد إشعار تجاوز مزايدتك' },
    line: { en: 'Back as the buyer, open your bids. Under Active bids you should see that you were outbid; press View auction, then Bid again on the watch to bid once more.', ar: 'عد إلى حساب المشتري وافتح مزايداتك. تحت «المزايدات النشطة» سترى أن مزايدتك تُجووزت؛ اضغط «عرض المزاد» ثم «زايد مجدداً» على الساعة لتزايد من جديد.' },
    sample: buyer,
    path: '/buyer',
    done: { kind: 'popup', deal: 'notice' },
  },
  {
    id: 'buy-now',
    title: { en: 'Buy Now', ar: 'اشترِ الآن' },
    line: { en: 'As the buyer, scroll down the watch page to the Buy now box and press Buy now. On the checkout, press See the total with fees, tick I accept this total of the amount shown, then press Reserve this watch. You should see the watch reserved for you and the payment step.', ar: 'بصفتك المشتري، مرّر صفحة الساعة إلى الأسفل حتى مربع «اشترِ الآن» ثم اضغط «اشترِ الآن». في صفحة الدفع اضغط «اعرض المجموع مع الرسوم»، وعلّم «أوافق على هذا المجموع» مع المبلغ الظاهر، ثم اضغط «احجز هذه الساعة». سترى الساعة محجوزة لك وخطوة الدفع.' },
    sample: buyer,
    path: `/watches/${id.buyNowWatch}`,
    done: { kind: 'route', path: '/orders/', prefix: true, keepsOrder: true },
  },
  {
    id: 'simulated-payment',
    title: { en: 'Pay with the practice payment', ar: 'ادفع بالدفع التجريبي' },
    line: { en: 'As the buyer, open the order with View order. On its payment panel, tick I accept this total of the amount shown if it asks, press Pay, then press Complete the payment (simulated); no money moves. You should see Paid and your receipt.', ar: 'بصفتك المشتري، افتح الطلب بالضغط على «عرض الطلب». في لوحة الدفع علّم «أوافق على هذا المجموع» مع المبلغ إن طُلب منك، ثم اضغط «ادفع»، ثم «أكمل الدفع (تجريبي)»؛ ولا تنتقل أي أموال. سترى «مدفوع» وإيصالك.' },
    sample: buyer,
    path: '/orders',
    done: { kind: 'action', action: 'payment-made' },
  },
  {
    id: 'shop-sees-order',
    title: { en: 'The shop sees the order', ar: 'المتجر يرى الطلب' },
    line: { en: 'As the shop staff, open Orders. The page starts on My own orders, which is empty for the shop\u2019s staff: under Show orders for, choose the shop, then open the paid order. You should see it paid and ready to hand over.', ar: 'بصفتك موظف المتجر، افتح الطلبات. تبدأ الصفحة على «طلباتي الخاصة» وهي فارغة لموظفي المتجر: تحت «عرض طلبات» اختر المتجر، ثم افتح الطلب المدفوع. سترى أنه مدفوع وجاهز للتسليم.' },
    sample: staff,
    path: '/orders',
    tourOrder: { organization: id.staffBusiness },
    done: { kind: 'route', path: '/orders/', prefix: true },
  },
  {
    id: 'make-offer',
    title: { en: 'Make an offer', ar: 'قدّم عرضًا' },
    line: { en: 'As the buyer, press Make an offer on a dealer’s watch. On Offers, type your price under Offer amount (USD), press Review exact fees, then press Send this offer. You should see it waiting for the dealer, shown as Awaiting seller.', ar: 'بصفتك المشتري، اضغط «تقديم عرض» على ساعة لدى تاجر. في صفحة العروض اكتب السعر تحت «قيمة العرض بالدولار الأمريكي»، واضغط «مراجعة الرسوم الدقيقة»، ثم «إرسال هذا العرض». سترى أنه بانتظار رد التاجر، ويظهر «بانتظار البائع».' },
    sample: buyer,
    path: `/watches/${id.offerWatch}`,
    done: { kind: 'action', action: 'offer-sent' },
  },
  {
    id: 'dealer-answers',
    title: { en: 'The dealer answers', ar: 'التاجر يرد' },
    line: { en: 'As the shop staff, on Offers tick the shop under Acting as (the round choices at the top; Personal is the default), then press Accept this offer, Reject offer or Send a counter price (a price higher than the one asked). The buyer’s tab shows the answer as it happens.', ar: 'بصفتك موظف المتجر، في «العروض» علّم المتجر تحت «التصرف باسم» (الخيارات الدائرية في الأعلى، والشخصي هو الافتراضي)، ثم اضغط «قبول هذا العرض» أو «رفض العرض» أو «إرسال سعر مقابل» (بسعر أعلى من المطلوب). يظهر الرد في نافذة المشتري فورًا.' },
    sample: staff,
    path: '/offers',
    done: { kind: 'action', action: 'offer-answered' },
  },
  {
    id: 'live-deal-popup',
    title: { en: 'Watch the live pop-up', ar: 'شاهد التنبيه المباشر' },
    line: { en: 'As the second buyer, reserve another watch: on the watch page scroll down to the Buy now box, press See the total with fees, tick I accept this total of the amount shown, then press Reserve this watch. The buyer’s tab should show a pop-up that the watch was just reserved.', ar: 'بصفتك المشتري الثاني، احجز ساعة أخرى: في صفحة الساعة مرّر إلى الأسفل حتى مربع «اشترِ الآن»، ثم اضغط «اعرض المجموع مع الرسوم»، وعلّم «أوافق على هذا المجموع» مع المبلغ الظاهر، ثم اضغط «احجز هذه الساعة». يجب أن تُظهر نافذة المشتري تنبيهًا بأن الساعة حُجزت للتو.' },
    sample: rival,
    path: `/watches/${id.rivalWatch}`,
    done: { kind: 'popup', deal: 'watch-reserved' },
  },
  {
    id: 'personalize-options',
    title: { en: 'Personalize a watch', ar: 'خصّص ساعة' },
    line: { en: 'As the buyer, choose an Official brand, a Base model and a Movement first. Then pick one choice under each of the four tabs: Color (Case, for example Black coated), Material (Case, for example Polished 316L steel), Dial (for example Silver sector dial) and Finishing (for example Black coated case). You should see the Price change with each choice; then press Save my choices.', ar: 'بصفتك المشتري، اختر أولاً «العلامة الرسمية» و«طراز الأساس» و«الحركة». ثم اختر خيارًا واحدًا تحت كل من التبويبات الأربعة: «اللون» (العلبة، مثل «مكسو بالأسود»)، و«المادة» (العلبة، مثل «فولاذ 316L لامع»)، و«الميناء» (مثل «ميناء قطاعي فضي»)، و«التشطيب» (مثل «علبة بطلاء أسود»). سترى «فرق السعر» يتغير مع كل اختيار؛ ثم اضغط «احفظ اختياراتي».' },
    sample: buyer,
    path: '/customize',
    done: { kind: 'route', path: '/customize' },
  },
  {
    id: 'personalize-3d',
    title: { en: 'Turn the 3D watch', ar: 'أدِر الساعة ثلاثية الأبعاد' },
    line: { en: 'As the buyer, with your choices saved, press Save movement for review under Movement until it shows Saved movement. Under Finishing you may also type a case back engraving in the Case back engraving box under the Case part. The watch already shows in 3D: drag it to turn it, and you should see your chosen case, dial, finishing and engraving on it. Press Save my choices again; after a reload, choose your design under Open a saved design and your choice is still there.', ar: 'بصفتك المشتري، بعد حفظ اختياراتك اضغط «احفظ الحركة للمراجعة» تحت «الحركة» حتى تظهر «الحركة المحفوظة». وتحت «التشطيب» يمكنك أيضًا كتابة نقش في خانة «نقش على ظهر العلبة» تحت جزء العلبة. الساعة تظهر بالأبعاد الثلاثة أصلًا: اسحبها لتديرها، وسترى العلبة والميناء والتشطيب والنقش التي اخترتها. اضغط «احفظ اختياراتي» مجدداً؛ وبعد إعادة التحميل اختر تصميمك تحت «افتح تصميماً محفوظاً» فيبقى اختيارك.' },
    sample: buyer,
    path: '/customize',
    done: { kind: 'route', path: '/customize' },
  },
  {
    id: 'care-request',
    title: { en: 'Ask a shop for care', ar: 'اطلب صيانة من متجر' },
    line: { en: 'As the buyer, ask a service shop to care for your watch: this step opens Find a shop (the care directory) on Sample Watch House, the made-up shop of your run (not Atelier Arz or the other shops, so the shop staff of your run see the request); the directory can list many shops, so if you open it yourself, press Explore services on Sample Watch House. Then press Save this service choice; this sends a request and books no work yet. Once the shop’s staff have written their diagnosis with Save the diagnosis and sent the price with Send a price, open My care jobs, press Accept exact lines and terms, then Pay now with the practice payment.', ar: 'بصفتك المشتري، اطلب من متجر صيانة أن يعتني بساعتك: تفتح هذه الخطوة «ابحث عن متجر» (دليل العناية) على «Sample Watch House»، المتجر التجريبي الخاص بجولتك (لا Atelier Arz ولا المتاجر الأخرى، كي يرى موظفو متجر جولتك الطلب)؛ وقد يعرض الدليل متاجر كثيرة، فإن فتحته بنفسك فاضغط «استكشف الخدمات» على «Sample Watch House». ثم «احفظ اختيار الخدمة»؛ يرسل هذا طلباً ولا يحجز عملاً بعد. بعد أن يكتب موظفو المتجر تشخيصهم بـ«احفظ التشخيص» ويرسلوا السعر بـ«أرسل السعر»، افتح «أعمال العناية بساعاتي» واضغط «قبول البنود والشروط الدقيقة»، ثم «ادفع الآن» بالدفع التجريبي.' },
    sample: buyer,
    // A story run opens the care directory on its own shop: the directory lists shops in an order unrelated to the run, so
    // with many runs the shop is past the first page. With no run the step keeps the plain care jobs page.
    path: run ? `/services?business=${id.staffBusiness}` : '/care/jobs',
    done: { kind: 'popup', deal: 'job' },
  },
  {
    id: 'business-job-work',
    title: { en: 'Do the job', ar: 'نفّذ العمل' },
    line: { en: 'As the shop staff, open the work list. Under Customer requests find the buyer’s request, press Write the diagnosis, fill in What you found, press Save the diagnosis, then press Send a price. When the buyer has accepted and paid, the job appears under Jobs: press Open job. Press Record watch received, fill in the watch, Where it is kept and Condition on arrival, and press Save arrival. Then fill in What happened (only your shop sees this) and What happens next, and press Record step.', ar: 'بصفتك موظف المتجر، افتح قائمة الأعمال. تحت «طلبات العملاء» ابحث عن طلب المشتري، واضغط «اكتب التشخيص»، واملأ «ما وجدته»، واضغط «احفظ التشخيص» ثم «أرسل السعر». حين يقبل المشتري ويدفع تظهر المهمة تحت «المهام»: اضغط «فتح المهمة». اضغط «تسجيل استلام الساعة»، واملأ الساعة و«مكان حفظها» و«حالتها عند الوصول»، ثم اضغط «حفظ الاستلام». بعدها املأ «ما الذي حدث (يراه متجرك فقط)» و«ما الذي يحدث بعد ذلك»، ثم اضغط «تسجيل الخطوة».' },
    sample: staff,
    path: '/business/work',
    done: { kind: 'action', action: 'job-step-saved' },
  },
  {
    id: 'business-job-quality',
    title: { en: 'See who may check the work', ar: 'اعرف من يحق له فحص العمل' },
    line: { en: 'As the shop staff, once the buyer has accepted the price, open the quality check for the job you just worked on. You should see that you recorded work on this job, so another staff member must check it. If the page says The check waits until every agreed line is recorded as done., record the remaining steps first.', ar: 'بصفتك موظف المتجر، بعد أن يقبل المشتري السعر، افتح فحص الجودة للمهمة التي عملت عليها للتو. سترى أنك سجّلت عملاً على هذه المهمة، لذا يجب أن يفحصها موظف آخر. إذا ظهر «ينتظر الفحص تسجيل إنجاز كل بند متفق عليه.» فسجّل الخطوات المتبقية أولاً.' },
    sample: staff,
    path: '/business/quality',
    done: { kind: 'route', path: '/business/quality' },
  },
  {
    id: 'care-history',
    title: { en: 'See the care history', ar: 'شاهد سجل الصيانة' },
    line: { en: 'Back as the buyer, open your care history. It lists only finished and checked jobs, so it may say No finished work yet. Press My care jobs to see your care jobs with each step recorded so far.', ar: 'عد إلى حساب المشتري وافتح سجل الصيانة. يعرض فقط الأعمال المنتهية والمفحوصة، لذا قد يظهر «لا توجد أعمال منتهية بعد». اضغط «أعمال العناية بساعاتي» لترى أعمال الصيانة الخاصة بك مع كل خطوة سُجّلت حتى الآن.' },
    sample: buyer,
    path: '/care/history',
    done: { kind: 'route', path: '/care/history' },
  },
  {
    id: 'inspections',
    title: { en: 'Record an inspection', ar: 'سجّل نتيجة فحص' },
    line: { en: 'As the operator, open the inspections assigned to you for the privately sold watch. Press Sign the custody receipt if it is asked, then Open inspection on the watch. If the page shows Passed for this watch, press Save handover to buyer, or press Record a new result to record it again. If it shows An earlier result no longer matches this watch, or no result yet, press Upload evidence with a photo or document, choose a result for each check, write What you found and why, tick I examined this watch and the uploaded evidence, and press Record inspection result.', ar: 'بصفتك المشرف، افتح الفحوصات المسندة إليك للساعة المبيعة بشكل خاص. اضغط «توقيع إيصال الحيازة» إن طُلب منك، ثم «فتح الفحص» على الساعة. إذا ظهرت «اجتاز» لهذه الساعة فاضغط «حفظ التسليم إلى المشتري»، أو اضغط «تسجيل نتيجة جديدة» لتسجّلها من جديد. وإذا ظهرت «لم تعد نتيجة سابقة تطابق هذه الساعة» أو لا توجد نتيجة بعد فاضغط «رفع الدليل» مع صورة أو مستند، واختر نتيجة لكل فحص، واكتب «ما وجدته وسبب القرار»، وعلّم «فحصت هذه الساعة والأدلة المرفوعة»، ثم اضغط «تسجيل نتيجة الفحص».' },
    sample: operator,
    path: '/operations/inspections',
    done: { kind: 'action', action: 'inspection-recorded' },
  },
  {
    id: 'auction-exceptions',
    title: { en: 'Handle auction exceptions', ar: 'عالج استثناءات المزادات' },
    line: { en: 'As the operator, open auction exceptions. You should see No bid is changed from this page., with Your auctions for a seller to cancel their own auction and operations support for a problem with a bid.', ar: 'بصفتك المشرف، افتح استثناءات المزادات. سترى «لا تتغير أي مزايدة من هذه الصفحة.»، مع «إدارة المزادات» ليلغي البائع مزاده، و«دعم العمليات» لأي مشكلة في مزايدة.' },
    sample: operator,
    path: '/operations/auction-exceptions',
    done: { kind: 'route', path: '/operations/auction-exceptions' },
  },
  {
    id: 'report-listing',
    title: { en: 'Report a listing', ar: 'أبلغ عن إعلان' },
    line: { en: 'As the buyer, on the sample watch, press Report this listing, press the Reason box once and pick an item from the list that opens, write What happened and press Submit report. You should see Report sent.', ar: 'بصفتك المشتري، على الساعة التجريبية، اضغط «أبلغ عن هذا الإعلان»، واضغط مربع «السبب» مرة واحدة واختر عنصراً من القائمة التي تفتح، واكتب «ماذا حدث»، ثم اضغط «إرسال البلاغ». سترى «تم إرسال البلاغ».' },
    sample: buyer,
    path: `/watches/${id.reportWatch}`,
    done: { kind: 'action', action: 'report-sent' },
  },
  {
    id: 'operator-handles-report',
    title: { en: 'Handle the report', ar: 'عالج البلاغ' },
    line: { en: 'As the operator, press Assign to me to claim the case, then choose a Decision, write a Reason for the decision and press Save decision. The fraud check is on Fraud signals: press Run check under Checks on this listing.', ar: 'بصفتك المشرف، اضغط «أسنده إليّ» لتتولى الحالة، ثم اختر «القرار»، واكتب «سبب القرار»، واضغط «احفظ القرار». فحص الاحتيال في «إشارات الاحتيال»: اضغط «شغّل الفحص» تحت «فحوصات هذا الإعلان».' },
    sample: operator,
    path: '/operations/moderation',
    done: { kind: 'action', action: 'decision-recorded' },
  },
  {
    id: 'inbox',
    title: { en: 'Read your inbox', ar: 'اقرأ صندوق الوارد' },
    line: { en: 'As the buyer, open the inbox. You should see news about your bids, offers, orders and care jobs; mark one read and open it.', ar: 'بصفتك المشتري، افتح صندوق الوارد. سترى أخبار مزايداتك وعروضك وطلباتك وأعمال الصيانة؛ علّم إشعارًا كمقروء ثم افتحه.' },
    sample: buyer,
    path: '/inbox',
    done: { kind: 'route', path: '/inbox' },
  },
  {
    id: 'settings',
    title: { en: 'Change your settings', ar: 'غيّر إعداداتك' },
    line: { en: 'As the buyer, open the settings, switch the language and the theme. You should see the whole site change at once.', ar: 'بصفتك المشتري، افتح الإعدادات، وبدّل اللغة والمظهر. سترى الموقع كله يتغير فورًا.' },
    sample: buyer,
    path: '/settings',
    done: { kind: 'route', path: '/settings' },
  },
  {
    id: 'buyer-sends-brand-request',
    title: { en: 'Send the personal order to the brand', ar: 'أرسل الطلب الشخصي إلى العلامة التجارية' },
    line: { en: 'As the buyer, open your custom requests. Opening this step in the Lab completes the sale of your story’s own watch, the one you paid for earlier, so that watch is now yours and is the one to choose under Link your watch. Under Resume draft, press Sample watch for the Lab walk, the one marked Not sent yet, to open your saved draft; one marked Sent is an earlier try and stays as it is. Press Give private consent for this request, choose a made-up text file that starts with DEMO: and press Agree. Back on the request, press Review your choices, then Send the reviewed request. Under Link your watch, choose a watch you bought here and press Link this watch. You should see Submitted for assessment and Linked.', ar: 'بصفتك المشتري، افتح طلباتك الخاصة. فتح هذه الخطوة في المختبر يُتمّ بيع ساعة قصتك التي دفعت ثمنها سابقًا، فتصبح الساعة ملكك وهي التي تختارها تحت «اربط ساعتك». تحت «استئناف المسودة» اضغط «Sample watch for the Lab walk» التي عليها «لم تُرسل بعد» لتفتح مسودتك المحفوظة؛ أما التي عليها «أُرسلت» فمن محاولة سابقة وتبقى كما هي. اضغط «امنح موافقتك الخاصة لهذا الطلب»، واختر ملفًا نصيًا مختلَقًا يبدأ بـ DEMO: ثم اضغط «أوافق». بعد العودة إلى الطلب اضغط «مراجعة اختياراتك» ثم «إرسال الطلب بعد مراجعته». وتحت «اربط ساعتك» اختر ساعة اشتريتها هنا واضغط «اربط هذه الساعة». سترى «تم الإرسال للمراجعة» و«تم الربط».' },
    sample: buyer,
    path: '/custom-requests',
    done: { kind: 'route', path: '/custom-requests' },
  },
  {
    id: 'staff-chooses-brand-people',
    title: { en: 'Choose who handles the request', ar: 'اختر من يتولى الطلب' },
    line: { en: 'As the brand approver, open Customization decisions and the buyer’s request. Under Who handles this request, choose Nadim Azar for Assesses the request, Rami Haddad for Approves the work, Hana Sleiman for Checks the quality and Nadim Azar for Steps in if something goes wrong, then press Save these people. You should see Saved.', ar: 'بصفتك معتمِد العلامة التجارية، افتح «قرارات التخصيص» ثم طلب المشتري. تحت «من يتولى هذا الطلب» اختر Nadim Azar لـ«يقيّم الطلب»، وRami Haddad لـ«يوافق على العمل»، وHana Sleiman لـ«يتحقق من الجودة»، وNadim Azar لـ«يتدخل إن حدث خطأ»، ثم اضغط «احفظ هؤلاء الأشخاص». سترى «تم الحفظ».' },
    sample: approver,
    path: '/business/customizations',
    done: { kind: 'route', path: '/business/customizations' },
  },
  {
    id: 'staff-assesses-brand-request',
    title: { en: 'Assess the request', ar: 'قيّم الطلب' },
    line: { en: 'As the brand assessor, open Official care. Under Business jobs, press Open assessment on the brand request, then Claim request. Choose Feasible, fill in Technical limitations and Lead-time basis, and press Record assessment. You should see Recorded.', ar: 'بصفتك مقيّم العلامة التجارية، افتح «العناية الرسمية». تحت «أعمال المنشأة» اضغط «فتح التقييم» على طلب العلامة التجارية، ثم «تولّي الطلب». اختر «قابل للتنفيذ»، واملأ «القيود الفنية» و«أساس مدة التنفيذ»، ثم اضغط «تسجيل التقييم». سترى «تم التسجيل».' },
    sample: assessor,
    path: '/services',
    done: { kind: 'route', path: '/services' },
  },
  {
    id: 'staff-sends-brand-quote',
    title: { en: 'Send the quote', ar: 'أرسل عرض السعر' },
    line: { en: 'As the brand assessor, press Send a quote on the recorded assessment. On Brand quotes, if Acting as shows Personal, choose Atelier Arz first, then fill in every box: type 150 under Workshop labor (or a price for each line shown), leave Disclosed assessment fee and Disclosed unrepaired return fee at 0, leave Indicative basis, not a valuation · Minimum and Indicative basis, not a valuation · Maximum at 0, and type 14 under Indicative lead time (days), the lead time from the recorded assessment. Then type a short text in each of Warranty terms, Modification terms and limits and Indicative basis, not a valuation, and press Send a quote. You should see Quote saved.', ar: 'بصفتك مقيّم العلامة التجارية، اضغط «إرسال عرض سعر» على التقييم المسجّل. في «عروض العلامة»، إذا ظهر «التصرف باسم» على «شخصي» فاختر Atelier Arz أولاً، ثم املأ كل الخانات: اكتب 150 تحت «عمل الورشة» (أو سعراً لكل بند معروض)، واترك «رسم الفحص المعلن» و«رسم الإرجاع دون إصلاح المعلن» على 0، واترك «أساس استرشادي وليس تقييماً · الحد الأدنى» و«أساس استرشادي وليس تقييماً · الحد الأقصى» على 0، واكتب 14 تحت «المدة الاسترشادية بالأيام»، وهي مدة التنفيذ من التقييم المسجّل. ثم اكتب نصاً قصيراً في كل من «شروط الضمان» و«شروط وحدود التعديل» و«أساس استرشادي وليس تقييماً»، ثم اضغط «إرسال عرض سعر». سترى «حُفظ عرض السعر».' },
    sample: assessor,
    path: '/services',
    done: { kind: 'route', path: '/brand-quotes' },
  },
  {
    id: 'buyer-accepts-brand-quote',
    title: { en: 'Accept the brand quote', ar: 'اقبل عرض سعر العلامة التجارية' },
    line: { en: 'As the buyer, open Brand quotes. If Acting as shows above the quotes, choose Personal. On the brand’s quote, tick I accept only these selected current lines, the exact total and the displayed terms, and the assessment fee box if it shows, then press Accept exact lines and terms. You should see Accepted.', ar: 'بصفتك المشتري، افتح «عروض العلامة». إذا ظهر «التصرف باسم» فوق العروض فاختر «شخصي». على عرض سعر العلامة التجارية علّم «أقبل هذه البنود الحالية المختارة فقط والمجموع الدقيق والشروط المعروضة.»، وخانة رسم الفحص إن ظهرت، ثم اضغط «قبول البنود والشروط الدقيقة». سترى «مقبول».' },
    sample: buyer,
    path: '/brand-quotes',
    done: { kind: 'route', path: '/brand-quotes' },
  },
  {
    id: 'operator-issues-brand-grant',
    title: { en: 'Issue the brand approval grant', ar: 'أصدر إذن موافقة العلامة التجارية' },
    line: { en: 'As the operator, open Brand approvals, review the brand quote the buyer accepted and press Issue grant. You should see Grant issued; an operator who is the buyer, the assessor or the approver is told another operator must review it.', ar: 'بصفتك المشرف، افتح «موافقات العلامات التجارية»، وراجع عرض السعر الذي قبله المشتري، ثم اضغط «أصدر الإذن». سترى «تم إصدار الإذن»؛ أما المشرف الذي هو المشتري أو المقيّم أو المعتمِد فيُبلَّغ بأن مشرفًا آخر يجب أن يراجعه.' },
    sample: operator,
    path: '/operations/brand-grants',
    done: { kind: 'route', path: '/operations/brand-grants' },
  },
  {
    id: 'brand-approves-request',
    title: { en: 'Approve or reject as the brand', ar: 'وافق أو ارفض بصفتك العلامة التجارية' },
    line: { en: 'As the brand approver, open Customization decisions, read the request with its grant, write a Decision reason and press Approve current scope or Reject current scope. You should see the decision recorded.', ar: 'بصفتك معتمِد العلامة التجارية، افتح «قرارات التخصيص»، واقرأ الطلب مع إذنه، واكتب «سبب القرار» ثم اضغط «الموافقة على النطاق الحالي» أو «رفض النطاق الحالي». سترى أن القرار سُجّل.' },
    sample: approver,
    path: '/business/customizations',
    done: { kind: 'route', path: '/business/customizations' },
  },
  ];
}

/** The steps with their `press` label and `happening` line added. */
function stepsFor(run: StoryRun | null): readonly LabStep[] {
  return baseStepsFor(run).map(step => ({ ...step, happening: happeningLines[step.id], ...(pressLabels[step.id] ? { press: pressLabels[step.id] } : {}) }));
}

/** Every screen state the class may want to look at, one click away. */
function reviewFor(run: StoryRun | null): readonly ReviewItem[] {
  const { id, buyer, seller, staff, operator } = context(run);
  return [
  { id: 'watches-no-match', title: { en: 'No matching watches', ar: 'لا ساعات مطابقة' }, line: { en: 'A search with no results and the way back to all watches.', ar: 'بحث بلا نتائج مع طريق العودة إلى كل الساعات.' }, sample: buyer, path: '/watches?q=zzzz' },
  { id: 'watches-list', title: { en: 'Watches list', ar: 'قائمة الساعات' }, line: { en: 'The full list with filters, sort and paging.', ar: 'القائمة الكاملة مع التصفية والترتيب والصفحات.' }, sample: buyer, path: '/watches' },
  { id: 'watch-inspected', title: { en: 'Inspection passed', ar: 'الفحص ناجح' }, line: { en: 'A watch page with its inspection result.', ar: 'صفحة ساعة مع نتيجة فحصها.' }, sample: buyer, path: `/watches/${id.inspectedWatch}` },
  { id: 'auction-leading', title: { en: 'Highest bidder', ar: 'صاحب أعلى مزايدة' }, line: { en: 'Your bid leads the auction.', ar: 'مزايدتك هي الأعلى في المزاد.' }, sample: buyer, path: `/watches/${id.auctionWatch}` },
  { id: 'auction-outbid', title: { en: 'Outbid', ar: 'تُجووزت مزايدتك' }, line: { en: 'Another buyer bid more, with a button to bid again.', ar: 'زايد مشترٍ آخر بسعر أعلى، مع زر للمزايدة من جديد.' }, sample: buyer, path: '/buyer' },
  { id: 'auction-won', title: { en: 'Auction won', ar: 'ربحت المزاد' }, line: { en: 'An ended auction that shows Sold and the winner.', ar: 'مزاد منتهٍ يظهر «مُباع» والفائز.' }, sample: buyer, path: `/watches/${id.soldAuctionWatch}` },
  { id: 'auction-no-sale', title: { en: 'No sale', ar: 'لم يتم البيع' }, line: { en: 'An ended auction whose bids did not reach the reserve.', ar: 'مزاد منتهٍ لم تبلغ مزايداته السعر الأدنى.' }, sample: buyer, path: `/watches/${id.noSaleAuctionWatch}` },
  { id: 'seller-auctions', title: { en: 'Seller’s auctions', ar: 'مزادات البائع' }, line: { en: 'The seller schedules an auction and sees past ones.', ar: 'البائع يجدول مزادًا ويرى مزاداته السابقة.' }, sample: seller, path: '/seller/auctions' },
  { id: 'order-reserved', title: { en: 'Watch reserved', ar: 'الساعة محجوزة' }, line: { en: 'Buy Now reserved the watch and the payment step is waiting.', ar: 'حجز «اشترِ الآن» الساعة، وخطوة الدفع بالانتظار.' }, sample: buyer, path: '/orders' },
  { id: 'order-paid', title: { en: 'Paid with receipt', ar: 'مدفوع مع الإيصال' }, line: { en: 'The practice payment went through and the receipt is shown.', ar: 'تم الدفع التجريبي ويظهر الإيصال.' }, sample: buyer, path: '/orders' },
  { id: 'order-refunded', title: { en: 'Returned and refunded', ar: 'مُرجعة ومُستردّة' }, line: { en: 'A return with its refund.', ar: 'إرجاع مع استرداد المبلغ.' }, sample: buyer, path: '/orders' },
  { id: 'shop-handover', title: { en: 'Shop handover', ar: 'تسليم المتجر' }, line: { en: 'The shop sees the paid order and hands the watch over.', ar: 'يرى المتجر الطلب المدفوع ويسلّم الساعة.' }, sample: staff, path: '/orders', tourOrder: { organization: id.staffBusiness } },
  { id: 'offer-waiting', title: { en: 'Offer waiting', ar: 'عرض بالانتظار' }, line: { en: 'The buyer’s offer waits for the dealer.', ar: 'عرض المشتري بانتظار رد التاجر.' }, sample: buyer, path: '/offers' },
  { id: 'offer-accepted', title: { en: 'Offer accepted', ar: 'العرض مقبول' }, line: { en: 'The dealer accepted and the watch is reserved.', ar: 'قبل التاجر العرض وحُجزت الساعة.' }, sample: buyer, path: '/offers' },
  { id: 'offer-countered', title: { en: 'Counter offer', ar: 'عرض مقابل' }, line: { en: 'The dealer answered with another price.', ar: 'ردّ التاجر بسعر آخر.' }, sample: buyer, path: '/offers' },
  { id: 'offer-declined', title: { en: 'Offer declined', ar: 'العرض مرفوض' }, line: { en: 'The dealer declined, or the offer was below the private minimum.', ar: 'رفض التاجر العرض، أو كان العرض أقل من الحد الأدنى الخاص.' }, sample: buyer, path: '/offers' },
  { id: 'dealer-offers', title: { en: 'Dealer’s offers', ar: 'عروض التاجر' }, line: { en: 'The shop’s list of offers to answer.', ar: 'قائمة العروض التي على المتجر الرد عليها.' }, sample: staff, path: '/offers' },
  { id: 'personalize-saved', title: { en: 'Personalized and saved', ar: 'تخصيص محفوظ' }, line: { en: 'Chosen options with their price, saved privately.', ar: 'خيارات مختارة مع سعرها، محفوظة بشكل خاص.' }, sample: buyer, path: '/customize' },
  { id: 'personalize-requests', title: { en: 'Customization decisions', ar: 'قرارات التخصيص' }, line: { en: 'The brand’s list of customization requests to decide.', ar: 'قائمة طلبات التخصيص التي على العلامة التجارية البتّ فيها.' }, sample: staff, path: '/business/customizations' },
  { id: 'job-work', title: { en: 'Job in progress', ar: 'عمل قيد التنفيذ' }, line: { en: 'The shop’s work list with a job in progress.', ar: 'قائمة أعمال المتجر مع عمل قيد التنفيذ.' }, sample: staff, path: '/business/work' },
  { id: 'job-quality', title: { en: 'Check by another staff member', ar: 'الفحص من موظف آخر' }, line: { en: 'The staff member who recorded the work is told another staff member must check it.', ar: 'يُبلَّغ الموظف الذي سجّل العمل بأن موظفًا آخر يجب أن يفحصه.' }, sample: staff, path: '/business/quality' },
  { id: 'job-changes', title: { en: 'Change requests', ar: 'طلبات التعديل' }, line: { en: 'Changes the buyer asked for on a job.', ar: 'التعديلات التي طلبها المشتري على عمل.' }, sample: staff, path: '/business/job-changes' },
  { id: 'care-jobs', title: { en: 'Your care jobs', ar: 'أعمال الصيانة الخاصة بك' }, line: { en: 'The buyer’s care jobs and where each stands.', ar: 'أعمال صيانة المشتري ومرحلة كل منها.' }, sample: buyer, path: '/care/jobs' },
  { id: 'care-history', title: { en: 'Care history', ar: 'سجل الصيانة' }, line: { en: 'Care jobs with their recorded steps.', ar: 'أعمال الصيانة بخطواتها المسجّلة.' }, sample: buyer, path: '/care/history' },
  { id: 'reports-queue', title: { en: 'Reports to handle', ar: 'بلاغات للمعالجة' }, line: { en: 'Reported listings waiting for the operator.', ar: 'إعلانات مُبلّغ عنها بانتظار المشرف.' }, sample: operator, path: '/operations/moderation' },
  { id: 'fraud-check', title: { en: 'Fraud check', ar: 'فحص الاحتيال' }, line: { en: 'The fraud check on a claimed case.', ar: 'فحص الاحتيال على حالة تولّاها المشرف.' }, sample: operator, path: '/operations/fraud-signals' },
  { id: 'operator-desk', title: { en: 'Operations desk', ar: 'مكتب العمليات' }, line: { en: 'The operator’s cases and queues.', ar: 'حالات المشرف وقوائم انتظاره.' }, sample: operator, path: '/operations/dashboard' },
  { id: 'seller-approved', title: { en: 'Seller approved', ar: 'البائع مقبول' }, line: { en: 'The application is approved, with the reviewer’s note.', ar: 'الطلب مقبول، مع ملاحظة المراجع.' }, sample: seller, path: '/seller/verification' },
  { id: 'seller-checks', title: { en: 'Seller checks', ar: 'طلبات البائعين' }, line: { en: 'The operator’s list of seller applications.', ar: 'قائمة طلبات البائعين لدى المشرف.' }, sample: operator, path: '/operations/verification' },
  { id: 'seller-listings', title: { en: 'Seller’s listings', ar: 'إعلانات البائع' }, line: { en: 'The seller’s watches on sale and in draft.', ar: 'ساعات البائع المعروضة للبيع والمسودات.' }, sample: seller, path: '/seller/listings' },
  { id: 'seller-public', title: { en: 'Seller’s page', ar: 'صفحة البائع' }, line: { en: 'What buyers see about the seller.', ar: 'ما يراه المشترون عن البائع.' }, sample: buyer, path: `/sellers/${id.seller}` },
  { id: 'inbox-news', title: { en: 'Inbox with news', ar: 'صندوق وارد فيه أخبار' }, line: { en: 'Notices about bids, offers, orders and care jobs.', ar: 'إشعارات عن المزايدات والعروض والطلبات وأعمال الصيانة.' }, sample: buyer, path: '/inbox' },
  { id: 'inbox-email', title: { en: 'Email previews', ar: 'معاينات البريد' }, line: { en: 'The sample emails the site would send.', ar: 'رسائل البريد التجريبية التي يرسلها الموقع.' }, sample: buyer, path: '/inbox/email' },
  { id: 'settings', title: { en: 'Settings', ar: 'الإعدادات' }, line: { en: 'Language, theme and account settings.', ar: 'اللغة والمظهر وإعدادات الحساب.' }, sample: buyer, path: '/settings' },
  { id: 'account', title: { en: 'Your account', ar: 'حسابك' }, line: { en: 'Account details and security.', ar: 'تفاصيل الحساب والأمان.' }, sample: buyer, path: '/account' },
  ];
}

const kept = new Map<string, { steps: readonly LabStep[]; review: readonly ReviewItem[] }>();
function of(run: StoryRun | null) {
  const name = run ? `${run.set}:${Object.values(run.ids).join(',')}` : 'demo';
  let value = kept.get(name);
  if (!value) { value = { steps: stepsFor(run), review: reviewFor(run) }; kept.set(name, value); }
  return value;
}
/** The tour for a story run, or the shared demo set's tour with none. The same run gives the same list. */
export function tourFor(run: StoryRun | null): readonly LabStep[] { return of(run).steps; }
/** The review list for a story run, or the shared demo set's with none. */
export function reviewItemsFor(run: StoryRun | null): readonly ReviewItem[] { return of(run).review; }
/** The shared demo set's tour: the default with no story run. */
export const tourSteps: readonly LabStep[] = tourFor(null);
export const reviewItems: readonly ReviewItem[] = reviewItemsFor(null);
