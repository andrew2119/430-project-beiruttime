import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import en from '../../../features/pricing/en.json';
import ar from '../../../features/pricing/ar.json';
import guidance from '../../../../packages/contracts-comms/help-policies/guidance.v1.json';

/*
 * The prices page teaches the fee rule to everyone: a short card with the rule,
 * one worked example and a way to Help's fee article sits above the sign-in
 * step for a guest, and stays above the private desk once signed in.
 */

const NOW=new Date('2026-11-28T10:00:00Z');
/* The accepted rule and example, checked against the figures Help publishes. */
const ACCEPTED={
 en:{rule:'The buyer pays the watch price plus 3%.',example:'At 5,000.00 USD the buyer pays 5,150.00 USD.',published:['plus 3%','At 5,000.00 USD the buyer pays 5,150.00 USD']},
 ar:{rule:'يدفع المشتري سعر الساعة مضافاً إليه ٣٪.',example:'بسعر ٥٬٠٠٠٫٠٠ USD يدفع المشتري ٥٬١٥٠٫٠٠ USD.',published:['مضافاً إليه ٣٪','بسعر ٥٬٠٠٠٫٠٠ USD يدفع المشتري ٥٬١٥٠٫٠٠ USD']},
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
  const accepted=ACCEPTED[locale],help=guidance.articles.find(article=>article.id==='fees')![locale].body;
  for(const figure of accepted.published)expect(help,'Help publishes the same figures').toContain(figure);
  await expect(rule.getByText(accepted.rule,{exact:true})).toBeVisible();
  await expect(rule.getByText(accepted.example,{exact:true})).toBeVisible();
  await expect(rule.getByRole('link',{name:t.feeHelp})).toHaveAttribute('href',`/${locale}/help#help-fees`);
  await expect(page.getByRole('heading',{name:t.signIn})).toBeVisible();
  expect(await before(page,t.feeRuleTitle,t.signIn),'the rule sits above the sign-in step').toBe(true);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'nothing runs off the side').toBe(true);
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
