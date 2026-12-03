import {readdirSync,readFileSync,statSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {expect,test} from '@playwright/test';
import {tourSteps} from '../../../features/lab/tour';

/*
 * A Lab line never leaves out a box, tick or button its page makes a person use.
 * For each step below, the line (English and Arabic) names every word its page asks for, and each
 * word is the page's own: it is read from the page catalogs under web/features and web/shell, so a
 * word that is not on any page cannot be asked for. The words were taken from the screens (required
 * fields, ticks, buttons) in the Lab audit of steps 1 to 33.
 */

const needs:Record<string,{en:string[];ar:string[]}>={
 'buyer-sends-brand-request':{en:["Link your watch","Link this watch"],ar:["اربط ساعتك","اربط هذه الساعة"]},
 'seller-applies':{en:["Made-up identity name", "Contact reference", "Made-up payout reference", "Made-up identity proof (.txt)", "Made-up proof that you have the watch (.txt)", "DEMO:", "Submit for private review"],ar:["اسم هوية مختلَق", "مرجع التواصل", "مرجع دفع مختلَق", "إثبات هوية مختلَق (.txt)", "إثبات مختلَق لحيازة الساعة (.txt)", "DEMO:", "إرسال للمراجعة الخاصة"]},
 'operator-approves-seller':{en:["Assign independent reviewer", "Open review", "Decision", "Approved", "Reason for this decision"],ar:["تعيين مراجع مستقل", "فتح المراجعة", "القرار", "مقبول", "سبب هذا القرار"]},
 'browse-watches':{en:["Explore watches", "Show watches", "More filters", "Minimum price (USD)", "Maximum price (USD)", "Sort by"],ar:["استعرض الساعات", "اعرض الساعات", "فلاتر إضافية", "السعر الأدنى", "السعر الأقصى", "الترتيب"]},
 'auction-bid':{en:["Review exact fees", "I reviewed this fee preview and current rules.", "Place bid", "Show all bids"],ar:["مراجعة الرسوم الدقيقة", "راجعت الرسوم والقواعد الحالية.", "تقديم مزايدة", "عرض كل المزايدات"]},
 'auction-outbid':{en:["Review exact fees", "I reviewed this fee preview and current rules.", "Place bid"],ar:["مراجعة الرسوم الدقيقة", "راجعت الرسوم والقواعد الحالية.", "تقديم مزايدة"]},
 'auction-outbid-notice':{en:["Active bids", "View auction", "Bid again"],ar:["المزايدات النشطة", "عرض المزاد", "زايد مجدداً"]},
 'buy-now':{en:["Buy now", "See the total with fees", "I accept this total of", "Reserve this watch"],ar:["اشترِ الآن", "اعرض المجموع مع الرسوم", "أوافق على هذا المجموع", "احجز هذه الساعة"]},
 'simulated-payment':{en:["View order", "I accept this total of", "Complete the payment (simulated)"],ar:["عرض الطلب", "أوافق على هذا المجموع", "أكمل الدفع (تجريبي)"]},
 'make-offer':{en:["Make an offer", "Offer amount (USD)", "Review exact fees", "Send this offer", "Awaiting seller"],ar:["تقديم عرض", "قيمة العرض بالدولار الأمريكي", "مراجعة الرسوم الدقيقة", "إرسال هذا العرض", "بانتظار البائع"]},
 'dealer-answers':{en:["Acting as", "Accept this offer", "Reject offer", "Send a counter price"],ar:["التصرف باسم", "قبول هذا العرض", "رفض العرض", "إرسال سعر مقابل"]},
 'live-deal-popup':{en:["See the total with fees", "I accept this total of", "Reserve this watch"],ar:["اعرض المجموع مع الرسوم", "أوافق على هذا المجموع", "احجز هذه الساعة"]},
 'personalize-options':{en:["Official brand", "Base model", "Movement", "Color", "Material", "Dial", "Finishing", "Price change", "Save my choices"],ar:["العلامة الرسمية", "طراز الأساس", "الحركة", "اللون", "المادة", "الميناء", "التشطيب", "فرق السعر", "احفظ اختياراتي"]},
 'personalize-3d':{en:["Save movement for review", "Saved movement", "Finishing", "Save my choices", "Open a saved design"],ar:["احفظ الحركة للمراجعة", "الحركة المحفوظة", "التشطيب", "احفظ اختياراتي", "افتح تصميماً محفوظاً"]},
 'care-request':{en:["My care jobs", "Find a shop", "Explore services", "Save this service choice", "Save the diagnosis", "Accept exact lines and terms", "Pay now"],ar:["أعمال العناية بساعاتي", "ابحث عن متجر", "استكشف الخدمات", "احفظ اختيار الخدمة", "احفظ التشخيص", "قبول البنود والشروط الدقيقة", "ادفع الآن"]},
 'business-job-work':{en:["Customer requests", "Write the diagnosis", "Send a price", "Open job", "Record watch received", "Where it is kept", "Condition on arrival", "Save arrival", "What happened (only your shop sees this)", "What happens next", "Record step"],ar:["طلبات العملاء", "اكتب التشخيص", "أرسل السعر", "فتح المهمة", "تسجيل استلام الساعة", "مكان حفظها", "حالتها عند الوصول", "حفظ الاستلام", "ما الذي حدث (يراه متجرك فقط)", "ما الذي يحدث بعد ذلك", "تسجيل الخطوة"]},
 'business-job-quality':{en:["recorded work on this job, so another staff member must check it.", "The check waits until every agreed line is recorded as done."],ar:["سجّلت عملاً على هذه المهمة، لذا يجب أن يفحصها موظف آخر.", "ينتظر الفحص تسجيل إنجاز كل بند متفق عليه."]},
 'care-history':{en:["No finished work yet", "My care jobs"],ar:["لا توجد أعمال منتهية بعد", "أعمال العناية بساعاتي"]},
 'shop-sees-order':{en:["Show orders for", "My own orders"],ar:["عرض طلبات", "طلباتي الخاصة"]},
 'inspections':{en:["An earlier result no longer matches this watch", "Save handover to buyer", "Record a new result", "Sign the custody receipt", "Open inspection", "Upload evidence", "What you found and why", "I examined this watch and the uploaded evidence", "Record inspection result"],ar:["لم تعد نتيجة سابقة تطابق هذه الساعة", "حفظ التسليم إلى المشتري", "تسجيل نتيجة جديدة", "توقيع إيصال الحيازة", "فتح الفحص", "رفع الدليل", "ما وجدته وسبب القرار", "فحصت هذه الساعة والأدلة المرفوعة", "تسجيل نتيجة الفحص"]},
 'auction-exceptions':{en:["No bid is changed from this page.", "Your auctions", "operations support"],ar:["لا تتغير أي مزايدة من هذه الصفحة.", "إدارة المزادات", "دعم العمليات"]},
 'report-listing':{en:["Report this listing", "Reason", "What happened", "Submit report", "Report sent"],ar:["أبلغ عن هذا الإعلان", "السبب", "ماذا حدث", "إرسال البلاغ", "تم إرسال البلاغ"]},
 'operator-handles-report':{en:["Assign to me", "Decision", "Reason for the decision", "Save decision", "Fraud signals", "Run check", "Checks on this listing"],ar:["أسنده إليّ", "القرار", "سبب القرار", "احفظ القرار", "إشارات الاحتيال", "شغّل الفحص", "فحوصات هذا الإعلان"]}
};

/** Every page word the app can show: the text of the catalogs and the screens. */
function pageText(){
 const roots=[resolve(__dirname,'../../../features'),resolve(__dirname,'../../../shell')];
 const parts:string[]=[];
 const walk=(dir:string)=>{
  for(const name of readdirSync(dir)){
   if(name==='node_modules')continue;
   const path=join(dir,name);
   if(statSync(path).isDirectory())walk(path);
   else if(/\.(json|ts|tsx)$/.test(name)&&!path.includes('/features/lab/'))parts.push(readFileSync(path,'utf8'));
  }
 };
 for(const root of roots)walk(root);
 return parts.join('\n');
}

const page=pageText();
const stepOf=(id:string)=>tourSteps.find(step=>step.id===id)!;

for(const locale of ['en','ar'] as const)for(const [id,words] of Object.entries(needs)){
 test(`step ${id}: the line names what its page needs, in ${locale}`,()=>{
  const line=stepOf(id).line[locale];
  expect(line,'the line is a real sentence').not.toEqual('');
  expect(words[locale].filter(word=>!page.includes(word)),'words that are not the page\'s own').toEqual([]);
  expect(words[locale].filter(word=>!line.includes(word)),'words the line does not name').toEqual([]);
 });
}
