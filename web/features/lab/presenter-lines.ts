import type { Bilingual } from './types';

/** What the presenter sees on screen and what to tell the professor, for every tour step.
 * `see` says what appears; `say` explains in plain words what is happening and why the business
 * needs it, never repeating the click instructions in the step's own line. */
export type PresenterLines = { see: Bilingual; say: Bilingual };

const lines = (see: Bilingual, say: Bilingual): PresenterLines => ({ see, say });

export const presenterLines: Readonly<Record<string, PresenterLines>> = {
  'seller-applies': lines(
    { en: 'A brand-new seller with no application yet, so the empty form is open. After sending, the page says the application is waiting for review.', ar: 'بائع جديد لم يقدّم أي طلب بعد، فيظهر النموذج فارغًا. بعد الإرسال تقول الصفحة إن الطلب بانتظار المراجعة.' },
    { en: 'Anyone can ask to sell here, but fakes are the biggest risk in watches. So a private seller first proves who they are and that they really hold the watch, and a person checks it before anything is listed.', ar: 'يستطيع أي شخص أن يطلب البيع هنا، لكن التقليد هو أكبر خطر في الساعات. لذلك يثبت البائع الخاص أولًا من هو وأنه يملك الساعة فعلًا، ويراجع شخص ذلك قبل أن يُعرض أي شيء.' },
  ),
  'operator-approves-seller': lines(
    { en: 'The operator’s queue of seller checks, then the application with its proof files and the decision form.', ar: 'قائمة المشرف لطلبات البائعين، ثم الطلب مع ملفات إثباته ونموذج القرار.' },
    { en: 'A person on our side, not the seller and not a machine, decides. Writing a reason is required so every approval can be explained later if someone asks.', ar: 'يقرّر شخص من جهتنا، لا البائع ولا آلة. وكتابة السبب إلزامية ليمكن شرح كل موافقة لاحقًا إن سأل أحد.' },
  ),
  'seller-sees-approval': lines(
    { en: 'The seller’s page now reads Approved, with the reviewer’s note.', ar: 'تقرأ صفحة البائع الآن «مقبول» مع ملاحظة المراجع.' },
    { en: 'The seller is never left guessing. They see the decision and the reason, and only now are they allowed to list watches.', ar: 'لا يُترك البائع في حيرة. يرى القرار وسببه، ولا يُسمح له بعرض الساعات إلا الآن.' },
  ),
  'browse-watches': lines(
    { en: 'The watches list changes to match the search, the price range and the order chosen.', ar: 'تتغير قائمة الساعات لتطابق البحث ونطاق السعر والترتيب المختار.' },
    { en: 'A visitor needs no account to look around. We want buyers to see what is for sale and what it costs before we ask anything of them.', ar: 'لا يحتاج الزائر إلى حساب ليتجول. نريد أن يرى المشترون ما هو معروض وسعره قبل أن نطلب منهم أي شيء.' },
  ),
  'watch-page': lines(
    { en: 'The watch page: photos, price, the seller and the inspection result.', ar: 'صفحة الساعة: الصور والسعر والبائع ونتيجة الفحص.' },
    { en: 'Buyers cannot touch a watch before paying, so the page shows what replaces trust: an independent inspection and who is selling.', ar: 'لا يستطيع المشتري لمس الساعة قبل الدفع، فتعرض الصفحة ما يحل محل الثقة: فحصًا مستقلًا وهوية البائع.' },
  ),
  'auction-bid': lines(
    { en: 'The fee preview with the exact total, then a message that you are the highest bidder.', ar: 'معاينة الرسوم بالمجموع الدقيق، ثم رسالة بأنك صاحب أعلى مزايدة.' },
    { en: 'We show every fee before the bid is placed, so nobody is surprised later. That honesty is how a marketplace earns repeat buyers.', ar: 'نعرض كل الرسوم قبل تقديم المزايدة حتى لا يُفاجأ أحد لاحقًا. بهذه الصراحة يكسب السوق مشترين يعودون.' },
  ),
  'auction-outbid': lines(
    { en: 'The second buyer’s bid is accepted and they become the highest bidder.', ar: 'تُقبل مزايدة المشتري الثاني ويصبح صاحب أعلى مزايدة.' },
    { en: 'Competition between buyers is what lifts the price, and the seller is the one who gains from it.', ar: 'المنافسة بين المشترين هي ما يرفع السعر، والبائع هو المستفيد منها.' },
  ),
  'auction-outbid-notice': lines(
    { en: 'Under Active bids the first buyer sees they were outbid, with a button to bid again.', ar: 'تحت «المزايدات النشطة» يرى المشتري الأول أنه تم تجاوزه، مع زر للمزايدة مجددًا.' },
    { en: 'The site tells the buyer straight away. Someone who learns too late they lost a watch does not come back.', ar: 'يخبر الموقع المشتري فورًا. من يعرف متأخرًا أنه خسر ساعة لا يعود.' },
  ),
  'buy-now': lines(
    { en: 'The checkout with the total and fees, then the watch shown as reserved for you with the payment step.', ar: 'صفحة الدفع بالمجموع والرسوم، ثم تظهر الساعة محجوزة لك مع خطوة الدفع.' },
    { en: 'Reserving takes the watch off sale for everyone else while the buyer pays. A dealer cannot sell the same watch twice.', ar: 'الحجز يسحب الساعة من البيع للجميع بينما يدفع المشتري، فلا يستطيع التاجر بيع الساعة نفسها مرتين.' },
  ),
  'simulated-payment': lines(
    { en: 'The order reads Paid and a receipt appears. No real money moved.', ar: 'يظهر الطلب «مدفوع» ويصدر إيصال. لم تُنقل أي أموال حقيقية.' },
    { en: 'In the real service the money is held safely and released to the seller only once the deal is complete. Today the payment is a practice one so we can show the whole flow.', ar: 'في الخدمة الفعلية تُحفظ الأموال بأمان ولا تصل إلى البائع إلا بعد إتمام الصفقة. اليوم الدفع تجريبي لنعرض المسار كله.' },
  ),
  'shop-sees-order': lines(
    { en: 'The shop’s order page shows it paid and ready to hand over.', ar: 'تُظهر صفحة طلب المتجر أنه مدفوع وجاهز للتسليم.' },
    { en: 'The shop only hands the watch over after the payment is confirmed, which protects the dealer as much as the buyer.', ar: 'لا يسلّم المتجر الساعة إلا بعد تأكيد الدفع، وهذا يحمي التاجر بقدر ما يحمي المشتري.' },
  ),
  'make-offer': lines(
    { en: 'The offer is sent and shows as Awaiting seller.', ar: 'يُرسل العرض ويظهر «بانتظار البائع».' },
    { en: 'Many dealers like to negotiate, as in a real shop. An offer lets the buyer and the dealer agree a price in the open instead of by private messages.', ar: 'كثير من التجار يحبون التفاوض كما في المتجر الحقيقي. يتيح العرض للمشتري والتاجر الاتفاق على السعر علنًا بدل الرسائل الخاصة.' },
  ),
  'dealer-answers': lines(
    { en: 'The dealer’s answer on the offer, and the buyer’s other tab updating by itself.', ar: 'رد التاجر على العرض، وتحديث نافذة المشتري الأخرى من تلقاء نفسها.' },
    { en: 'The dealer can accept, refuse or counter. The buyer hears at once, so a good deal is not lost while someone is away from their phone.', ar: 'يستطيع التاجر القبول أو الرفض أو تقديم سعر مقابل. ويعلم المشتري فورًا فلا تضيع صفقة جيدة لأن أحدهم بعيد عن هاتفه.' },
  ),
  'live-deal-popup': lines(
    { en: 'A pop-up in the first buyer’s tab saying the watch was just reserved.', ar: 'نافذة منبثقة في تبويب المشتري الأول تقول إن الساعة حُجزت للتو.' },
    { en: 'Real watches are one of a kind. Live news tells people the moment a watch is taken, so nobody keeps hoping for one that is gone.', ar: 'الساعات الحقيقية فريدة. تخبر الأخبار الحية الناس لحظة أخذ الساعة فلا يبقى أحد يأمل بساعة ذهبت.' },
  ),
  'personalize-options': lines(
    { en: 'The price updates with every choice of case, dial and movement.', ar: 'يتحدث السعر مع كل اختيار للعلبة والميناء والحركة.' },
    { en: 'Official brands let buyers personalize a watch. The price is shown while choosing so the buyer knows the cost of every wish before committing.', ar: 'تتيح العلامات الرسمية تخصيص الساعة. يظهر السعر أثناء الاختيار فيعرف المشتري كلفة كل رغبة قبل الالتزام.' },
  ),
  'personalize-3d': lines(
    { en: 'A 3D watch you can turn, showing your case, dial, finishing and engraving.', ar: 'ساعة ثلاثية الأبعاد يمكنك تدويرها، تعرض علبتك وميناءك واللمسة النهائية والنقش.' },
    { en: 'Seeing the watch before ordering it avoids disappointment and returns. The saved design is the exact request the brand will later review.', ar: 'رؤية الساعة قبل طلبها تتجنب خيبة الأمل والإرجاع. والتصميم المحفوظ هو الطلب نفسه الذي ستراجعه العلامة لاحقًا.' },
  ),
  'care-request': lines(
    { en: 'The shop’s diagnosis and price, then the job accepted and paid with the practice payment.', ar: 'تشخيص المتجر وسعره، ثم قبول المهمة ودفعها بالدفع التجريبي.' },
    { en: 'Owners need their watch looked after. The shop writes down what is wrong and the exact price first, and the buyer agrees to precisely that, so there is no surprise bill.', ar: 'يحتاج أصحاب الساعات إلى من يعتني بها. يكتب المتجر أولًا ما العطل والسعر الدقيق، ويوافق المشتري على ذلك بالضبط، فلا فاتورة مفاجئة.' },
  ),
  'business-job-work': lines(
    { en: 'The job shows the watch received, its condition and each recorded step.', ar: 'تُظهر المهمة استلام الساعة وحالتها وكل خطوة مسجّلة.' },
    { en: 'The shop records the watch’s condition on arrival and every step it takes. That record protects the owner and the shop if there is ever a disagreement.', ar: 'يسجّل المتجر حالة الساعة عند وصولها وكل خطوة يقوم بها. وهذا السجل يحمي المالك والمتجر عند أي خلاف.' },
  ),
  'business-job-quality': lines(
    { en: 'A message that the person who did the work cannot check it, and the checks waiting for other staff.', ar: 'رسالة بأن من نفّذ العمل لا يستطيع فحصه، وفحوص تنتظر موظفين آخرين.' },
    { en: 'A second pair of eyes checks the work. Nobody marks their own homework, which is how the business keeps its quality honest.', ar: 'يفحص شخص آخر العمل. لا أحد يصحح واجبه بنفسه، وهكذا تحافظ الشركة على أمانة الجودة.' },
  ),
  'care-history': lines(
    { en: 'The care history lists finished and checked jobs, or says No finished work yet.', ar: 'يعرض سجل العناية الأعمال المنتهية والمفحوصة، أو يقول «لا أعمال منتهية بعد».' },
    { en: 'Only finished and checked work goes into a watch’s history. A trusted history is what makes a watch worth more when it is resold.', ar: 'لا يدخل في سجل الساعة إلا العمل المنتهي والمفحوص. والسجل الموثوق هو ما يرفع قيمة الساعة عند إعادة بيعها.' },
  ),
  'inspections': lines(
    { en: 'The inspection form with an uploaded evidence file, a result for each check and the written findings.', ar: 'نموذج الفحص مع ملف دليل مرفوع ونتيجة لكل فحص والملاحظات المكتوبة.' },
    { en: 'For a privately sold watch, one of our own people examines it and records the evidence. Buyers rely on that result instead of the seller’s word alone.', ar: 'للساعة المبيعة بشكل خاص يفحصها أحد أفرادنا ويسجّل الدليل. يعتمد المشترون على هذه النتيجة بدل كلام البائع وحده.' },
  ),
  'auction-exceptions': lines(
    { en: 'A page that says No bid is changed from this page, and points to the seller and to operations support.', ar: 'صفحة تقول إنه لا تُغيَّر أي مزايدة منها، وتوجّه إلى البائع وإلى دعم العمليات.' },
    { en: 'Even we cannot quietly change a bid. If an auction has a problem it goes through a visible, recorded route, which keeps the bidding fair.', ar: 'حتى نحن لا نستطيع تغيير مزايدة بصمت. إن وُجدت مشكلة في مزاد فهي تمر عبر مسار ظاهر ومسجّل، وهذا يحفظ عدالة المزايدة.' },
  ),
  'report-listing': lines(
    { en: 'A short confirmation that the report was sent.', ar: 'تأكيد قصير بأن البلاغ أُرسل.' },
    { en: 'Buyers are our best defence against fakes and scams. Any listing can be reported in a few seconds, and a person looks at every report.', ar: 'المشترون أفضل دفاع لنا ضد التقليد والاحتيال. يمكن الإبلاغ عن أي إعلان في ثوانٍ، ويراجع شخص كل بلاغ.' },
  ),
  'operator-handles-report': lines(
    { en: 'The case claimed by the operator, the decision saved, and the fraud signals with their check results.', ar: 'الحالة مُسندة إلى المشرف، والقرار محفوظ، وإشارات الاحتيال مع نتائج الفحص.' },
    { en: 'One person owns each case, so nothing is dropped, and the written decision means a seller can be treated fairly. The fraud check helps spot patterns a human might miss.', ar: 'يتولى شخص واحد كل حالة فلا يضيع شيء، والقرار المكتوب يضمن معاملة البائع بإنصاف. ويساعد فحص الاحتيال على كشف أنماط قد يفوتها الإنسان.' },
  ),
  'inbox': lines(
    { en: 'News about bids, offers, orders and care jobs, with one item marked read and opened.', ar: 'أخبار عن المزايدات والعروض والطلبات وأعمال العناية، مع عنصر وُسم مقروءًا وفُتح.' },
    { en: 'Everything that matters to a person gathers in one place, so a deal never stalls because someone missed a message.', ar: 'يجتمع كل ما يهم الشخص في مكان واحد، فلا تتعطل صفقة لأن أحدهم فاتته رسالة.' },
  ),
  'settings': lines(
    { en: 'The whole site changes language and look at once.', ar: 'يتغير الموقع كله في اللغة والمظهر دفعة واحدة.' },
    { en: 'We serve Lebanon and the region, so every page works in English and Arabic, right to left, with a light and a dark look.', ar: 'نخدم لبنان والمنطقة، لذلك تعمل كل صفحة بالإنجليزية والعربية من اليمين إلى اليسار، بمظهر فاتح وآخر داكن.' },
  ),
  'buyer-sends-brand-request': lines(
    { en: 'The request shows Submitted for assessment and the buyer’s own watch Linked.', ar: 'يظهر الطلب «تم الإرسال للمراجعة» وتظهر ساعة المشتري «تم الربط».' },
    { en: 'A buyer can ask the official brand to customize the watch they own. They must give consent first and link the watch they really bought here, so the brand knows exactly which watch it is touching.', ar: 'يستطيع المشتري أن يطلب من العلامة الرسمية تخصيص ساعته. عليه أولًا أن يمنح موافقته ويربط الساعة التي اشتراها هنا، لتعرف العلامة أي ساعة تعمل عليها بالضبط.' },
  ),
  'staff-chooses-brand-people': lines(
    { en: 'Four roles each show a chosen person, then the word Saved.', ar: 'تظهر أربعة أدوار لكل منها شخص مختار، ثم كلمة «تم الحفظ».' },
    { en: 'Different people assess, approve and check the work, plus one who steps in if something goes wrong. Splitting the jobs means no single person can approve their own work.', ar: 'أشخاص مختلفون يقيّمون ويعتمدون ويفحصون العمل، وآخر يتدخل عند أي خلل. وتقسيم المهام يمنع أي شخص من اعتماد عمله بنفسه.' },
  ),
  'staff-assesses-brand-request': lines(
    { en: 'The assessment recorded, with its limits and lead time, and the word Recorded.', ar: 'التقييم مسجّل بحدوده ومدته، مع كلمة «تم التسجيل».' },
    { en: 'Before quoting, a person who knows the watch says honestly what can and cannot be done, and how long it takes. Promising only what is possible protects the brand’s name.', ar: 'قبل التسعير يقول شخص يعرف الساعة بصراحة ما يمكن فعله وما لا يمكن، وكم يستغرق. ولا يعد إلا بالممكن حمايةً لسمعة العلامة.' },
  ),
  'staff-sends-brand-quote': lines(
    { en: 'The quote saved with its price lines, lead time and terms.', ar: 'عرض السعر محفوظ بخطوط سعره ومدته وشروطه.' },
    { en: 'The price is split into clear lines, with the warranty and the limits written down. The buyer will accept exactly these lines and nothing hidden.', ar: 'ينقسم السعر إلى بنود واضحة مع كتابة الضمان والحدود. سيقبل المشتري هذه البنود بالضبط دون أي شيء مخفي.' },
  ),
  'buyer-accepts-brand-quote': lines(
    { en: 'The quote shows Accepted.', ar: 'يظهر عرض السعر «مقبول».' },
    { en: 'The buyer agrees to the exact lines, the total and the terms. What is agreed here is what the brand must deliver.', ar: 'يوافق المشتري على البنود الدقيقة والمجموع والشروط. وما اتُّفق عليه هنا هو ما يجب أن تنفذه العلامة.' },
  ),
  'operator-issues-brand-grant': lines(
    { en: 'The message Grant issued, or a note that another operator must review it.', ar: 'رسالة «صدر الإذن»، أو ملاحظة بأن على مشرف آخر أن يراجعه.' },
    { en: 'Before a brand touches a customer’s watch, someone independent from our side checks the accepted quote and gives permission. An operator who is part of the deal cannot approve it.', ar: 'قبل أن تلمس العلامة ساعة العميل، يراجع شخص مستقل من جهتنا عرض السعر المقبول ويمنح الإذن. ولا يستطيع مشرف طرف في الصفقة أن يوافق عليها.' },
  ),
  'brand-approves-request': lines(
    { en: 'The decision recorded on the request, next to its grant.', ar: 'القرار مسجّل على الطلب بجانب إذنه.' },
    { en: 'The brand has the final word on its own watches. Its approver reads the request with the permission and writes a reason, so the work starts only when everyone agrees.', ar: 'للعلامة الكلمة الأخيرة في ساعاتها. يقرأ معتمِدها الطلب مع الإذن ويكتب سببًا، فلا يبدأ العمل إلا باتفاق الجميع.' },
  ),
};
