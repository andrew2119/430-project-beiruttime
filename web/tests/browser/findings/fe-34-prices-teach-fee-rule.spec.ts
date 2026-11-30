import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import {openAtRest} from '../visual/at-rest';
import en from '../../../features/pricing/en.json';
import ar from '../../../features/pricing/ar.json';
import guidance from '../../../../packages/contracts-comms/help-policies/guidance.v1.json';

/*
 * The prices page teaches the fee rules to everyone: one card for a watch sale
 * (buyer 3%, seller 5%) and one for a job (the business pays 5%), each with a
 * dollar example, the terms that stay and a way to its Help article. They sit
 * above the sign-in step for a guest, and above the private desk once signed in.
 */

const NOW=new Date('2026-11-28T10:00:00Z');
/* The accepted rules and dollar examples, checked against the figures Help publishes. */
const ACCEPTED={
 en:{rule:'The buyer pays the watch price plus 3%.',sellerRule:'The seller pays 5% of the watch price.',jobRule:'The business pays one 5% platform fee on the job price.',
  watch:['5,000.00 USD','150.00 USD','5,150.00 USD','250.00 USD','4,750.00 USD'],job:['5,000.00 USD','5,000.00 USD','250.00 USD','4,750.00 USD'],
  published:{fees:['5,150.00 USD','250.00 USD','4,750.00 USD'],jobs:['250.00 USD','4,750.00 USD']}},
 ar:{rule:'يدفع المشتري سعر الساعة مضافاً إليه ٣٪.',sellerRule:'يدفع البائع ٥٪ من سعر الساعة.',jobRule:'تدفع الشركة رسم منصة واحداً قدره ٥٪ من سعر العمل.',
  watch:['٥٬٠٠٠٫٠٠ USD','١٥٠٫٠٠ USD','٥٬١٥٠٫٠٠ USD','٢٥٠٫٠٠ USD','٤٬٧٥٠٫٠٠ USD'],job:['٥٬٠٠٠٫٠٠ USD','٥٬٠٠٠٫٠٠ USD','٢٥٠٫٠٠ USD','٤٬٧٥٠٫٠٠ USD'],
  published:{fees:['٥٬١٥٠٫٠٠ USD','٢٥٠٫٠٠ USD','٤٬٧٥٠٫٠٠ USD'],jobs:['٢٥٠٫٠٠ USD','٤٬٧٥٠٫٠٠ USD']}},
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
  const accepted=ACCEPTED[locale],article=(id:'fees'|'jobs')=>guidance.articles.find(item=>item.id===id)![locale].body;
  for(const id of ['fees','jobs'] as const)for(const figure of accepted.published[id])expect(article(id),'Help publishes the same figures').toContain(figure);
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
  for(const card of [rule,job])await expect(card.getByText(t.feeFixed,{exact:true})).toBeVisible();
  await expect(job.getByText(t.feeJobKept,{exact:true})).toBeVisible();
  for(const [id,link] of [['fees',t.feeHelp],['jobs',t.feeJobHelp]] as const){
   await page.goto(`/${locale}/prices`);
   await page.getByRole('link',{name:link,exact:true}).click();
   await expect(page).toHaveURL(new RegExp(`/${locale}/help#help-${id}$`));
   const published=page.locator(`article[aria-labelledby="help-${id}"]`);
   for(const figure of accepted.published[id])await expect(published,'the linked article shows the figures').toContainText(figure);
  }
 });

 test(`a phone on its side still stacks the two cards in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await page.setViewportSize({width:844,height:390});
  await serve(page,false,()=>undefined);
  await page.goto(`/${locale}/prices`);
  const card=(name:string)=>page.locator('.l14-fee-card').filter({has:page.getByRole('heading',{level:2,name})});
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
  const name=`prices-page-${locale}-${size}`,file=info.outputPath(`${name}.png`);
  await page.screenshot({path:file,animations:'disabled'});
  await info.attach(name,{path:file,contentType:'image/png'});
 });
}
