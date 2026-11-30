import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,localePath,PREFERENCES} from '../fixtures/worst-case';
import {openAtRest} from '../visual/at-rest';
import guidance from '../../../../packages/contracts-comms/help-policies/guidance.v1.json';
import {copy} from '../../../features/help-policies/copy';

/*
 * Help speaks to buyers in plain words. The four buyer sections (buying a
 * watch, fees, auctions and offers, payment deadlines) each end with one worked
 * example on its own line, no section uses system wording, and the precise
 * rules kept beside a section for operators never show on the page. Every
 * section is a card that lists one rule per line, and clearing a search is a
 * raised button.
 */

const BUYER_SECTIONS=['buyer','fees','auction','payments'];
// Written out here on purpose: the page must say these whatever the guidance file holds.
const FEE_RULES={en:['As the buyer you pay the watch price plus 3%.','The seller pays 5% of the watch price.','A full refund returns the watch price only.'],
 ar:['يدفع المشتري سعر الساعة مضافاً إليه ٣٪.','يدفع البائع ٥٪ من سعر الساعة.','الاسترداد الكامل يعيد سعر الساعة فقط.']};
// Obligations that once shared a sentence, each on its own line.
const APART={
 en:{fees:['Fees already paid are not refunded, even if the sale is cancelled.',...FEE_RULES.en],
  payments:['For card, you have 24 hours.','For Whish Money or OMT Pay, you have 48 hours.'],
  support:['No contact details have been provided, so phone, email and an office are unavailable here.','This page cannot deliver password resets.','A first reply is due within 24 hours.','Escalation is due after 48 hours without progress.','Every held case needs one staff member responsible for it.','Every held case also needs a next step.'],
  returns:['An accepted cancellation after payment but before dispatch pauses the order for a refund review.'],
  auction:['You can set the most you are willing to pay.','The site then bids for you up to that amount.','You can raise your maximum.','You cannot lower it.','A counteroffer replaces it.','The 48 hours start again with the counteroffer.'],
  seller:['The proof is accepted only with that one-time code.','If you change which watch is listed, you send new proof.','If you list the watch again, you send new proof.'],
  buyer:['If an action does not finish, it stays pending.','Try the same action again rather than starting a new one.'],
  warranty:['Arrange a manual review before you send the watch.','Arrange who will hold it before you send it.'],
  'failed-inspection':['Loss or damage opens a held case.','Loss or damage also starts a simulated insurance review of the declared value.'],
  authentication:["The watch goes to the assigned expert's stated intake place in Beirut.",'It travels by the approved simulated courier route chosen at checkout.','A pickup stays ready for 7 calendar days.','The pickup reminder comes after 48 hours.','A missed deadline never marks the watch received automatically.','It never pays anyone automatically.'],
  jobs:['The business must clearly confirm every appointment, in Beirut time.','Then accept a separate job quote.','Pay for that job on the platform.','Finished work is normally not refunded.','Accepted parts that were used up are normally not refunded.','The business pays one 5% platform fee on the job price.','The business receives 95% of the job price.'],
  business:['Being a dealer does not give permission to customize.','Colleagues act only for the business they selected.','Colleagues act only on the records they have permission for.']},
 ar:{fees:['لا تُسترد الرسوم المدفوعة حتى لو أُلغي البيع.',...FEE_RULES.ar],
  payments:['مهلة البطاقة ٢٤ ساعة.','مهلة Whish Money أو OMT Pay هي ٤٨ ساعة.'],
  support:['لم تُقدَّم تفاصيل اتصال، فالهاتف والبريد والمقر غير متاحة هنا.','لا يمكن لهذه الصفحة تسليم استعادة كلمة المرور.','الرد الأول مطلوب خلال ٢٤ ساعة.','يجب التصعيد بعد ٤٨ ساعة دون تقدم.','تحتاج كل حالة معلقة إلى موظف واحد مسؤول عنها.','تحتاج كل حالة معلقة أيضاً إلى خطوة تالية.'],
  returns:['قبول الإلغاء بعد الدفع وقبل الإرسال يوقف التنفيذ لمراجعة الاسترداد.'],
  auction:['يمكنك تحديد أقصى مبلغ تقبل دفعه.','يزايد الموقع عنك حتى هذا المبلغ.','يمكنك رفع حدك الأقصى.','لا يمكنك خفضه.','يحل العرض المقابل محله.','تبدأ ٤٨ ساعة جديدة مع العرض المقابل.'],
  seller:['لا يُقبل الإثبات إلا بهذا الرمز.','إذا غيّرت الساعة المعروضة ترسل إثباتاً جديداً.','إذا أعدت عرض الساعة ترسل إثباتاً جديداً.'],
  buyer:['إذا لم تكتمل عملية ما تبقى معلّقة.','أعد المحاولة بالعملية نفسها بدلاً من بدء عملية جديدة.'],
  warranty:['رتّب مراجعة يدوية قبل أن ترسل الساعة.','رتّب من سيحوزها قبل أن ترسلها.'],
  'failed-inspection':['الفقد أو التلف يفتح حالة معلقة.','الفقد أو التلف يبدأ أيضاً مراجعة تأمين تجريبية بالقيمة المعلنة.'],
  authentication:['تُسلم الساعة إلى موقع الاستلام الذي يعلنه الخبير المكلف في بيروت.','تُنقل عبر مسار الناقل التجريبي المعتمد الذي اختير عند الدفع.','يبقى الاستلام جاهزاً ٧ أيام تقويمية.','يأتي تذكير الاستلام بعد ٤٨ ساعة.','تفويت الموعد لا يسجل استلام الساعة تلقائياً.','كما لا يدفع لأحد تلقائياً.'],
  jobs:['يجب أن تؤكد الشركة كل موعد صراحةً بتوقيت بيروت.','ثم اقبل عرض عمل منفصلاً.','ادفع ثمن ذلك العمل عبر المنصة.','لا يُسترد العمل المنجز عادةً.','لا تُسترد القطع المقبولة التي استُهلكت عادةً.','تدفع الشركة رسم منصة واحداً بنسبة ٥٪ من سعر العمل.','تتلقى الشركة ٩٥٪ من سعر العمل.'],
  business:['صفة التاجر لا تمنح إذناً بالتخصيص.','يعمل الزملاء للشركة التي اختاروها فقط.','يعمل الزملاء على السجلات المسموح لهم بها فقط.']}};
const EXAMPLE={en:'Example:',ar:'مثال:'} as const;
// How many rules each section lists in both languages, written out so two lines joined into one fail here.
const RULES_PER_SECTION:Record<string,number>={buyer:6,seller:12,business:10,fees:5,jobs:19,payments:7,auction:11,authentication:18,'failed-inspection':12,returns:14,warranty:9,support:16,terms:12};
const SYSTEM_WORDS=[/integer cents/i,/\baction reference/i,/\batomic\b/i,/\bcanonical\b/i,/admission order/i,/\bE\d{2}\b/];

type Article={id:string;en:{title:string;body:string};ar:{title:string;body:string};operator?:{en:string;ar:string}};
const articles=(guidance as {articles:Article[]}).articles;

for(const {locale,theme} of PREFERENCES){
 test.describe(`help in ${locale} ${theme}`,()=>{
  test.beforeEach(async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   await openAtRest(page,localePath(locale,'/help'));
  });

  test('gives each buyer section one worked example on its own line',async({page})=>{
   for(const id of BUYER_SECTIONS){
    const article=articles.find(entry=>entry.id===id)!;
    const section=page.locator(`article[aria-labelledby="help-${id}"]`);
    await expect(section.getByRole('heading',{level:2,name:article[locale].title})).toBeVisible();
    const body=section.locator('.l20-help-copy');
    const text=await body.innerText();
    expect(text.split(EXAMPLE[locale]).length-1,`${id} has one example`).toBe(1);
    expect(text,`${id} starts its example on a new line`).toMatch(new RegExp(`\\n${EXAMPLE[locale]}`));
   }
  });

  test('uses no system wording',async({page})=>{
   const text=await page.locator('#main-content').innerText();
   for(const word of SYSTEM_WORDS)expect(text).not.toMatch(word);
  });

  test('never shows the rules kept for operators',async({page})=>{
   const text=await page.locator('#main-content').innerText();
   const kept=articles.filter(article=>article.operator);
   expect(kept.length).toBeGreaterThan(0);
   for(const article of kept)expect(text).not.toContain(article.operator![locale].slice(0,60));
  });

  test('lists every section one rule per line',async({page})=>{
   for(const article of articles){
    const section=page.locator(`article[aria-labelledby="help-${article.id}"]`);
    const rules=article[locale].body.split('\n').filter(line=>!line.startsWith(EXAMPLE[locale]));
    await expect(section.getByRole('listitem'),`${article.id} lists each of its rules apart`).toHaveCount(RULES_PER_SECTION[article.id]!);
    await expect(section.getByRole('listitem')).toHaveText(rules);
    // Every line, the worked example's note included, stands whole in its published place.
    await expect(section.locator('.l20-help-copy :is(li,p)')).toHaveText(article[locale].body.split('\n'));
    // A worked example is set apart from the rules around it by its own filled box.
    for(const line of article[locale].body.split('\n').filter(line=>line.startsWith(EXAMPLE[locale])))
     await expect(section.locator('.l20-help-copy p').filter({hasText:line})).not.toHaveCSS('background-color','rgba(0, 0, 0, 0)');
   }
  });

  test('keeps all thirteen sections and each published rule on its own line',async({page})=>{
   await expect(page.locator('#main-content article')).toHaveCount(13);
   for(const [id,rules] of Object.entries(APART[locale])){
    const items=page.locator(`article[aria-labelledby="help-${id}"]`).getByRole('listitem');
    for(const rule of rules)await expect(items.filter({hasText:rule})).toHaveText(rule);
   }
  });

  test('clears a search with a raised button',async({page})=>{
   const search=page.getByRole('search',{name:copy[locale].search}).getByRole('textbox',{name:copy[locale].search});
   await search.fill('Whish Money');
   await expect(page.locator('#main-content article')).toHaveCount(1);
   await expect(page.locator('#main-content article[aria-labelledby="help-payments"]')).toBeVisible();
   const clear=page.getByRole('button',{name:copy[locale].clear});
   await expect(clear).toHaveAttribute('data-raised','');
   await clear.click();
   await expect(search).toHaveValue('');
   await expect(page.locator('#main-content article')).toHaveCount(13);
  });
 });
}

/** The page scrolls inside its frame, so the window grows until every card is on it before a whole-page picture. */
async function unroll(page:Page,width:number,height:number){
 const tray=page.locator('#main-content');
 const hidden=await tray.evaluate(node=>node.scrollHeight-node.clientHeight);
 if(hidden>0)await page.setViewportSize({width,height:height+hidden});
 expect(await tray.evaluate(node=>node.scrollWidth<=node.clientWidth+1),'nothing runs off the side of the page').toBe(true);
}

for(const locale of ['en','ar'] as const){
 for(const size of [{name:'1440',width:1440,height:900},{name:'390',width:390,height:844}]){
  test(`help pictures in ${locale} at ${size.name}`,async({page,context,baseURL},info)=>{
   await page.setViewportSize({width:size.width,height:size.height});
   await chooseTheme(context,baseURL!,'light');
   await openAtRest(page,localePath(locale,'/help'));
   const shoot=async(state:string,fullPage:boolean)=>{
    const name=`help-${state}-${locale}-${size.name}`,file=info.outputPath(`${name}.png`);
    await page.screenshot({path:file,fullPage,animations:'disabled'});
    await info.attach(name,{path:file,contentType:'image/png'});
   };
   await unroll(page,size.width,size.height);
   await shoot('page',true);
   await page.setViewportSize({width:size.width,height:size.height});
   await page.getByRole('search',{name:copy[locale].search}).getByRole('textbox',{name:copy[locale].search}).fill('Whish Money');
   await expect(page.getByRole('button',{name:copy[locale].clear})).toBeVisible();
   await shoot('search',false);
   // The tray scrolls on its own, so it is the box that would run off the side.
   expect(await page.locator('#main-content').evaluate(node=>node.scrollWidth<=node.clientWidth+1),'nothing in the filtered page runs off the side').toBe(true);
  });
 }
}
