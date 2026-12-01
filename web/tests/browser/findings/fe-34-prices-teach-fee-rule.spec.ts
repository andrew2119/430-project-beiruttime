import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import {openAtRest} from '../visual/at-rest';
import en from '../../../features/pricing/en.json';
import ar from '../../../features/pricing/ar.json';

/*
 * The prices page teaches the fee rules to everyone: one card for a watch sale
 * (buyer 3%, seller 5%) and one for a job (the business pays 5%), each with a
 * dollar example, the terms that stay and a way to its Help article. They sit
 * above the sign-in step for a guest, and above the private desk once signed in.
 * On that desk the buyer picks a published watch by name; no reference or
 * revision is ever typed.
 */

const NOW=new Date('2026-11-28T10:00:00Z');
/* The accepted rules and dollar examples, and the figures the linked Help articles must show. */
const ACCEPTED={
 en:{rule:'The buyer pays the watch price plus 3%.',sellerRule:'The seller pays 5% of the watch price.',jobRule:'The business pays one 5% platform fee on the job price.',
  watch:['5,000.00 USD','150.00 USD','5,150.00 USD','250.00 USD','4,750.00 USD'],job:['5,000.00 USD','5,000.00 USD','250.00 USD','4,750.00 USD'],
  published:{fees:['5,150.00 USD','250.00 USD','4,750.00 USD'],jobs:['250.00 USD','4,750.00 USD']},
  fixed:'A price you accept keeps the same fees and terms. They are never changed quietly.',
  saleKept:'Fees already paid are not refunded, even if the sale is cancelled. A full refund returns the watch price only.',
  jobKept:'When a full refund is allowed, you get the whole job price back. The business fee is not taken out of your money. A business fee already paid is not refunded, and an unpaid one is still owed by the business.'},
 ar:{rule:'يدفع المشتري سعر الساعة مضافاً إليه ٣٪.',sellerRule:'يدفع البائع ٥٪ من سعر الساعة.',jobRule:'تدفع الشركة رسم منصة واحداً قدره ٥٪ من سعر العمل.',
  watch:['٥٬٠٠٠٫٠٠ USD','١٥٠٫٠٠ USD','٥٬١٥٠٫٠٠ USD','٢٥٠٫٠٠ USD','٤٬٧٥٠٫٠٠ USD'],job:['٥٬٠٠٠٫٠٠ USD','٥٬٠٠٠٫٠٠ USD','٢٥٠٫٠٠ USD','٤٬٧٥٠٫٠٠ USD'],
  published:{fees:['٥٬١٥٠٫٠٠ USD','٢٥٠٫٠٠ USD','٤٬٧٥٠٫٠٠ USD'],jobs:['٢٥٠٫٠٠ USD','٤٬٧٥٠٫٠٠ USD']},
  fixed:'السعر الذي تقبله يحتفظ بالرسوم والشروط نفسها، ولا تتغير بصمت.',
  saleKept:'الرسوم المدفوعة لا تُرد حتى لو أُلغي البيع. يعيد الاسترداد الكامل سعر الساعة فقط.',
  jobKept:'عندما يُسمح برد كامل، تستعيد سعر العمل كاملاً. لا يُقتطع رسم الشركة من أموالك. رسم الشركة المدفوع لا يُرد، وغير المدفوع يبقى مستحقاً على الشركة.'},
};
const api='/api/web/v1';
const BUYER='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const session=(organizations:string[]=[])=>({access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations,organization_grants:[]},access_fingerprint:'fingerprint-1'});
type Answer={status?:number;body:unknown};
const unavailable:Answer={status:503,body:{error:{code:'unavailable',request_id:'finding-test'}}};
/** Signs the buyer in (or leaves a guest signed out) and answers the page's own requests; anything else is an outage. */
async function serve(page:Page,signedIn:boolean|string[],answer:(key:string,address:URL,body:unknown)=>Answer|undefined){
 const seen:{key:string;address:URL;body:unknown}[]=[];
 await page.clock.setFixedTime(NOW);
 await page.route('**/api/**',async route=>{
  const request=route.request(),address=new URL(request.url()),key=`${request.method()} ${address.pathname}`;
  const body=request.postData()?JSON.parse(request.postData()!):undefined;
  seen.push({key,address,body});
  const reply=key===`POST ${api}/identity/v1/accounts/refresh`?signedIn?{body:session(Array.isArray(signedIn)?signedIn:[])}:{status:401,body:{error:{code:'unauthenticated',request_id:'finding-test'}}}
   :signedIn?answer(key,address,body)??unavailable:unavailable;
  await route.fulfill({status:reply.status??200,contentType:'application/json',body:JSON.stringify(reply.body)});
 });
 return seen;
}

const before=async(page:Page,first:string,second:string)=>page.evaluate(([a,b])=>{
 const find=(text:string)=>Array.from(document.querySelectorAll('h2,h3')).find(node=>node.textContent===text);
 const x=find(a),y=find(b);return !!x&&!!y&&!!(x.compareDocumentPosition(y)&Node.DOCUMENT_POSITION_FOLLOWING);
},[first,second]);

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en;
 test(`a guest learns the fee rule before signing in in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,false,()=>undefined);
  await page.goto(`/${locale}/prices`);
  const rule=page.locator('.bt-card').filter({has:page.getByRole('heading',{level:2,name:t.feeRuleTitle})});
  await expect(rule).toBeVisible();
  const accepted=ACCEPTED[locale];
  await expect(rule.getByText(accepted.rule,{exact:true})).toBeVisible();
  await expect(rule.getByText(accepted.sellerRule,{exact:true})).toBeVisible();
  await expect(rule.locator('.bt-fact-value')).toHaveText(accepted.watch);
  await expect(rule.getByRole('link',{name:t.feeHelp})).toHaveAttribute('href',`/${locale}/help#help-fees`);
  const job=page.locator('.bt-card').filter({has:page.getByRole('heading',{level:2,name:t.feeJobTitle})});
  await expect(job.getByText(accepted.jobRule,{exact:true})).toBeVisible();
  await expect(job.locator('.bt-fact-value')).toHaveText(accepted.job);
  await expect(job.getByRole('link',{name:t.feeJobHelp})).toHaveAttribute('href',`/${locale}/help#help-jobs`);
  await expect(page.getByRole('heading',{name:t.signIn})).toBeVisible();
  expect(await before(page,t.feeRuleTitle,t.signIn),'the rule sits above the sign-in step').toBe(true);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'nothing runs off the side').toBe(true);
  for(const card of [rule,job])await expect(card.getByText(accepted.fixed,{exact:true})).toBeVisible();
  await expect(rule.getByText(accepted.saleKept,{exact:true})).toBeVisible();
  await expect(job.getByText(accepted.jobKept,{exact:true})).toBeVisible();
  /* On a phone both sections start far down Help, so only the link can bring them into view. */
  await page.setViewportSize({width:390,height:844});
  for(const [id,link] of [['fees',t.feeHelp],['jobs',t.feeJobHelp]] as const){
   await page.goto(`/${locale}/prices`);
   /* The page redraws once the visit is known to be signed out; a press before that can be lost with it. */
   await expect(page.getByRole('heading',{name:t.signIn})).toBeVisible();
   await page.getByRole('link',{name:link,exact:true}).click();
   await expect(page).toHaveURL(new RegExp(`/${locale}/help#help-${id}$`));
   const published=page.locator(`article[aria-labelledby="help-${id}"]`);
   for(const figure of accepted.published[id])await expect(published,'the linked article shows the figures').toContainText(figure);
   await expect(page.locator(`#help-${id}`),'the link opens at its own section').toBeInViewport();
   await expect(page.locator(`#help-${id}`)).toBeFocused();
   const shot=`prices-help-${id}-${locale}-390`,picture=test.info().outputPath(`${shot}.png`);
   await page.screenshot({path:picture,animations:'disabled'});
   await test.info().attach(shot,{path:picture,contentType:'image/png'});
  }
 });

 test(`a phone on its side still stacks the two cards in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await page.setViewportSize({width:844,height:390});
  await serve(page,false,()=>undefined);
  await page.goto(`/${locale}/prices`);
  const card=(name:string)=>page.getByRole('article').filter({has:page.getByRole('heading',{level:2,name})});
  await expect(card(t.feeJobTitle)).toBeVisible();
  const watch=(await card(t.feeRuleTitle).boundingBox())!,job=(await card(t.feeJobTitle).boundingBox())!;
  expect(job.y,'the job card sits under the watch card').toBeGreaterThanOrEqual(watch.y+watch.height);
 });

 test(`the rule stays above the signed-in desk in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,true,key=>key===`GET ${api}/pricing/v1/quotes`?{body:{items:[],total:0,page:1,page_size:20}}:undefined);
  await page.goto(`/${locale}/prices`);
  await expect(page.getByRole('heading',{level:2,name:t.createQuote})).toBeVisible();
  await expect(page.getByRole('heading',{level:2,name:t.feeRuleTitle})).toBeVisible();
  expect(await before(page,t.feeRuleTitle,t.createQuote),'the rule opens the desk').toBe(true);
 });
}

const WATCH_ID='7b1c0a2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d';
const published={id:WATCH_ID,revision:3,title:'Omega Speedmaster Professional 1969',brand:'Omega',model:'Speedmaster',location:'Beirut',price:{amount:'4800.00',currency:'USD'},sale_mode:'fixed',sale_state:'available',thumbnail:null,published_at:'2026-11-27T10:00:00Z',ends_at:null,demo:false};
const preview={id:'9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a',owner_id:BUYER,subject_id:WATCH_ID,subject_revision:3,purpose:'purchase',currency:'USD',price_minor:480000,schedule_id:'usd-v2',source:'listing',source_verified:true,revision:1,minor_unit_exponent:2,buyer_fee_minor:14400,seller_commission_minor:24000,seller_net_minor:456000,shipping_minor:0,tax_minor:0,payable_minor:494400,sample:true,created_at:'2026-11-28T10:00:00Z',expires_at:'2026-11-28T10:15:00Z',reviewed_at:null,rounding:'half_up',fx:null,commission_basis:'price_excluding_buyer_fee_shipping_tax',policy:{revision:2,buyer_fee_bps:300,seller_commission_bps:500,shipping:'sample_zero',tax:'sample_zero',fx:'not_applied',currency_exponents:{USD:2,LBP:2}}};
test('a result page too old to follow reads the watch list again from its start',async({page})=>{
 const seen=await serve(page,true,(key,address)=>{
  if(key===`GET ${api}/pricing/v1/quotes`)return {body:{items:[],total:0,page:1,page_size:20}};
  if(key!==`GET ${api}/catalog/v1/discovery/watches`)return undefined;
  return address.searchParams.get('cursor')?{status:422,body:{error:{code:'invalid_cursor',request_id:'finding-test'}}}
   :{body:{items:[published],next_cursor:'old-page',server_time:'2026-11-28T10:00:00Z'}};
 });
 await openAtRest(page,'/en/prices');
 await page.getByRole('button',{name:en.chooseWatch,exact:true}).click();
 await page.getByRole('button',{name:en.showMore,exact:true}).click();
 await expect.poll(()=>seen.filter(item=>item.address.pathname===`${api}/catalog/v1/discovery/watches`).map(item=>item.address.searchParams.get('cursor'))).toEqual([null,'old-page',null]);
 await expect(page.getByRole('radio',{name:new RegExp(published.title)})).toBeVisible();
 await expect(page.getByRole('heading',{name:en.checkEntryTitle})).toHaveCount(0);
});

test('pressing Try again twice reads a failed page, and then an expired list, once each',async({page})=>{
 const seen=await serve(page,true,key=>{
  if(key===`GET ${api}/pricing/v1/quotes`)return {body:{items:[],total:0,page:1,page_size:20}};
  if(key===`GET ${api}/catalog/v1/discovery/watches`)return {body:{items:[published],next_cursor:'more',server_time:'2026-11-28T10:00:00Z'}};
  return undefined;
 });
 let reads=0,release=()=>{};
 const held=new Promise<void>(done=>{release=done;});
 // Registered after the page's other answers, so it takes the next page's reads: the first fails, the second is held and then found too old.
 await page.route(address=>address.searchParams.get('cursor')==='more',async route=>{
  const again=++reads>1;
  if(again)await held;
  await route.fulfill({status:again?422:503,contentType:'application/json',body:JSON.stringify(again?{error:{code:'invalid_cursor',request_id:'finding-test'}}:unavailable.body)});
 });
 await openAtRest(page,'/en/prices');
 await page.getByRole('button',{name:en.chooseWatch,exact:true}).click();
 await page.getByRole('button',{name:en.showMore,exact:true}).click();
 const again=page.getByRole('button',{name:en.retry,exact:true});
 await again.click();
 await expect.poll(()=>reads).toBe(2);
 await again.click();
 release();
 await expect(again).toHaveCount(0);
 await expect(page.getByRole('button',{name:en.showMore,exact:true})).toBeVisible();
 expect(reads,'the held read answers both presses').toBe(2);
 expect(seen.filter(item=>item.address.pathname===`${api}/catalog/v1/discovery/watches`),'the expired list is read from its start once').toHaveLength(2);
});

test('a search too wide to answer asks for a narrower one and offers no retry',async({page})=>{
 const seen=await serve(page,true,(key,address)=>{
  if(key===`GET ${api}/pricing/v1/quotes`)return {body:{items:[],total:0,page:1,page_size:20}};
  if(key!==`GET ${api}/catalog/v1/discovery/watches`)return undefined;
  if(address.searchParams.get('q'))return {body:{items:[published],next_cursor:null,server_time:'2026-11-28T10:00:00Z'}};
  return {status:503,body:{error:{code:'search_window_unavailable',request_id:'finding-test'}}};
 });
 const searches=()=>seen.filter(item=>item.address.pathname===`${api}/catalog/v1/discovery/watches`).map(item=>item.address.searchParams.get('q'));
 await openAtRest(page,'/en/prices');
 await page.getByRole('button',{name:en.chooseWatch,exact:true}).click();
 await expect(page.getByRole('heading',{name:en.narrowSearch})).toBeVisible();
 await expect(page.getByRole('button',{name:en.retry,exact:true})).toHaveCount(0);
 await page.getByRole('main').getByRole('button',{name:en.search,exact:true}).click();
 // Shut and opened again, the refusal stays and nothing is sent.
 await page.getByRole('button',{name:en.chooseWatch,exact:true}).click();
 await expect(page.getByRole('searchbox',{name:en.searchWatches})).toBeHidden();
 await page.getByRole('button',{name:en.chooseWatch,exact:true}).click();
 await expect(page.getByRole('heading',{name:en.narrowSearch})).toBeVisible();
 await page.getByRole('searchbox',{name:en.searchWatches}).fill('Omega');
 await page.getByRole('main').getByRole('button',{name:en.search,exact:true}).click();
 await expect(page.getByRole('radio',{name:new RegExp(published.title)})).toBeVisible();
 expect(searches(),'the unchanged search sends nothing, by Search or by reopening').toEqual([null,'Omega']);
});

for(const locale of ['en','ar'] as const)for(const [size,viewport] of [['1440',{width:1440,height:2200}],['390',{width:390,height:3600}]] as const){
 test(`a signed-in buyer picks a watch by name for a preview in ${locale} at ${size}`,async({page,context,baseURL},info)=>{
  const t=locale==='ar'?ar:en;
  await page.setViewportSize(viewport);
  await chooseTheme(context,baseURL!,'light');
  const seen=await serve(page,true,(key,address)=>{
   if(key===`GET ${api}/pricing/v1/quotes`)return {body:{items:[],total:0,page:1,page_size:20}};
   if(key===`GET ${api}/catalog/v1/discovery/watches`)return {body:{items:[published],next_cursor:null,server_time:'2026-11-28T10:00:00Z'}};
   if(key===`GET ${api}/catalog/v1/discovery/watches/${WATCH_ID}`)return {body:published};
   if(key===`POST ${api}/pricing/v1/quotes`||address.pathname===`${api}/pricing/v1/quotes/${preview.id}`)return {body:preview};
   return undefined;
  });
  await openAtRest(page,`/${locale}/prices`);
  await expect(page.getByText(t.chooseWatchFirst,{exact:true})).toBeVisible();
  await expect(page.locator('input[name="subject"],input[name="subject_revision"]')).toHaveCount(0);
  await expect(page.getByRole('button',{name:t.createQuote})).toHaveCount(0);
  expect(seen.some(item=>item.address.pathname===`${api}/catalog/v1/discovery/watches`),'the list is read only when opened').toBe(false);
  await page.getByRole('button',{name:t.chooseWatch,exact:true}).click();
  await page.getByRole('radio',{name:new RegExp(published.title)}).check();
  await page.getByRole('button',{name:t.useWatch,exact:true}).click();
  await expect(page.getByRole('button',{name:t.changeWatch,exact:true})).toBeFocused();
  await expect(page.getByRole('button',{name:t.changeWatch,exact:true})).toBeVisible();
  await page.getByRole('radio',{name:t.listingSource,exact:true}).check();
  await expect(page.locator('input[name="price"]'),'a listed price is shown, not typed').toHaveCount(0);
  await page.getByRole('button',{name:t.createQuote}).click();
  await expect(page.getByRole('button',{name:t.reviewQuote})).toBeVisible();
  expect(seen.find(item=>item.key===`POST ${api}/pricing/v1/quotes`)!.body).toEqual({subject_id:WATCH_ID,subject_revision:3,price_minor:480000,currency:'USD',purpose:'purchase',source:'listing',schedule_id:'usd-v2'});
  await expect(page.locator('strong').filter({hasText:published.title}),'the preview names its watch').toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'nothing runs off the side').toBe(true);
  const name=`prices-pick-${locale}-${size}`,file=info.outputPath(`${name}.png`);
  await page.screenshot({path:file,animations:'disabled'});
  await info.attach(name,{path:file,contentType:'image/png'});
 });
}

/* The pictures the captain reviews: the whole public prices page, wide and phone. */
/* Tall viewports: the shell scrolls inside its own frame, so a document capture could stop at the fold. */
for(const locale of ['en','ar'] as const)for(const [size,viewport] of [['1440',{width:1440,height:1700}],['390',{width:390,height:2600}]] as const){
 test(`prices pictures in ${locale} at ${size}`,async({page,context,baseURL},info)=>{
  const t=locale==='ar'?ar:en;
  await page.setViewportSize(viewport);
  await chooseTheme(context,baseURL!,'light');
  await serve(page,false,()=>undefined);
  await openAtRest(page,`/${locale}/prices`);
  await expect(page.getByRole('heading',{level:2,name:t.feeJobTitle})).toBeVisible();
  await expect(page.getByRole('heading',{name:t.signIn})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'nothing runs off the side').toBe(true);
  const card=(title:string)=>page.getByRole('article').filter({has:page.getByRole('heading',{level:2,name:title})});
  const watch=(await card(t.feeRuleTitle).boundingBox())!,job=(await card(t.feeJobTitle).boundingBox())!;
  if(size==='1440')expect(Math.abs(job.y-watch.y),'the two cards sit side by side on a wide screen').toBeLessThan(1);
  else expect(job.y,'the job card sits under the watch card on a phone').toBeGreaterThanOrEqual(watch.y+watch.height);
  const name=`prices-page-${locale}-${size}`,file=info.outputPath(`${name}.png`);
  await page.screenshot({path:file,animations:'disabled'});
  await info.attach(name,{path:file,contentType:'image/png'});
 });
}

// Diagnostic only, not for main: the Show more press taken in the steps a click makes, with the
// watch list held part-way open between them. A click first brings the control into view, which
// scrolls the list's clipped inside; the list then finishes opening, which takes that scroll back,
// and the press lands where the control was a moment before.
test.describe('diagnostic show more', () => {
 for (const [name, early] of [['press while the list opens', true], ['press once the list has opened', false]] as const) {
  for (let round = 0; round < 4; round++) test(`diagnostic show more: ${name} round ${round}`, async ({page}) => {
   const seen = await serve(page, true, (key, address) => {
    if (key === `GET ${api}/pricing/v1/quotes`) return {body: {items: [], total: 0, page: 1, page_size: 20}};
    if (key !== `GET ${api}/catalog/v1/discovery/watches`) return undefined;
    return address.searchParams.get('cursor') ? {status: 422, body: {error: {code: 'invalid_cursor', request_id: 'finding-test'}}}
     : {body: {items: [published], next_cursor: 'old-page', server_time: '2026-11-28T10:00:00Z'}};
   });
   await openAtRest(page, '/en/prices');
   await page.addStyleTag({content: '.bt-fold{transition-duration:3000ms!important}'});
   const open = page.getByRole('button', {name: en.chooseWatch, exact: true});
   await open.click();
   const fold = page.locator(`[id="${await open.getAttribute('aria-controls')}"]`);
   if (early) await fold.evaluate(node => { for (const motion of node.getAnimations()) { motion.pause(); motion.currentTime = 900; } });
   else await fold.evaluate(node => Promise.all(node.getAnimations().map(motion => { motion.finish(); return motion.finished; })));
   const more = page.getByRole('button', {name: en.showMore, exact: true});
   await more.scrollIntoViewIfNeeded();
   const inside = page.locator(`[id="${await open.getAttribute('aria-controls')}"] .bt-fold-content`);
   const scrolled = await inside.evaluate(node => node.scrollTop);
   const box = (await more.boundingBox())!;
   await fold.evaluate(node => Promise.all(node.getAnimations().map(motion => { motion.finish(); return motion.finished; })));
   const after = {scroll: await inside.evaluate(node => node.scrollTop), box: await more.boundingBox()};
   const hit = await page.evaluate(([x, y]) => { const node = document.elementFromPoint(x, y); return node ? `${node.tagName}.${node.className}` : null; }, [box.x + box.width / 2, box.y + box.height / 2]);
   await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
   await page.waitForTimeout(1000);
   const cursors = seen.filter(item => item.address.pathname === `${api}/catalog/v1/discovery/watches`).map(item => item.address.searchParams.get('cursor'));
   console.log(`DIAG show more ${name} round ${round} scrolled=${scrolled} box=${JSON.stringify(box)} after=${JSON.stringify(after)} hit=${hit} cursors=${JSON.stringify(cursors)}`);
   // Every round fails on purpose, so the gate keeps its record.
   expect({cursors, recorded: true}).toEqual({cursors: early ? [null] : [null, 'old-page', null], recorded: false});
  });
 }
});
