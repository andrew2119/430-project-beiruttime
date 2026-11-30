import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import en from '../../../features/job-changes/en.json';
import ar from '../../../features/job-changes/ar.json';

/**
 * A buyer asks the business to change something on a paid order, the business
 * answers on its job changes page, and the order shows the answer.
 */

const api='/api/web/v1';
const ORDER='7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
const BUSINESS='2b1a0f9e-8d7c-4b6a-9f5e-4d3c2b1a0f9e';
const ASK='Please fit the blue leather strap instead of the black one.';
const REPLY='We will fit the blue strap before shipping.';

type Item={change_id:string;order_id:string;state:'asked'|'accepted'|'declined';request:string;reply:string;asked_at:string;answered_at:string|null};

/** One in-memory service for both people, so the answer given by one is what the other reads. */
async function serve(page:Page,side:'buyer'|'business',items:Item[],loseReply=false){
 const session={access_token:'synthetic',access_fingerprint:'private-'+side,token_type:'Bearer',expires_in:900,account:{id:'sample-'+side,email:side+'@example.test',display_name:side==='buyer'?'Sample Buyer':'Sample Staff'},principal:{
  actor:{subject_id:side==='buyer'?'sample-buyer':'sample-staff',session_id:'sample-session',organization_id:null},
  roles:side==='buyer'?['buyer']:['buyer','brand'],permissions:[],organizations:side==='buyer'?[]:[BUSINESS],
  organization_grants:side==='buyer'?[]:[{organization_id:BUSINESS,roles:['brand'],permissions:['business.jobs.write']}]}};
 await page.route('**/api/**',async route=>{
  const request=route.request(),url=new URL(request.url()),path=url.pathname,key=`${request.method()} ${path}`;
  // The queue and the answer belong to the business that took the order, so it has to be named.
  const holder=url.searchParams.get('organization_id')===BUSINESS;
  const waiting=items.some(item=>item.state==='asked');
  let status=200,body:unknown;
  if(key===`POST ${api}/identity/v1/accounts/refresh`)body=session;
  else if(path.endsWith(`/orders/${ORDER}/record`))body={order_id:ORDER,listing_id:null,role:side==='buyer'?'buyer':'seller',next_step:'not_recorded',waiting_on:null,money_status:'held',milestones:[{kind:'paid',at:'2026-11-29T09:00:00+00:00'}],receipt:null};
  else if(key===`GET ${api}/orders/v1/orders/${ORDER}/changes`)body={role:side,can_ask:side==='buyer'&&!waiting,can_answer:side==='business',can_accept:true,items};
  else if(key===`POST ${api}/orders/v1/orders/${ORDER}/changes`){
   if(!waiting)items.unshift({change_id:'change-1',order_id:ORDER,state:'asked',request:request.postDataJSON().request,reply:'',asked_at:'2026-11-30T03:00:00+00:00',answered_at:null});
   // Saved, but the answer never arrives: the page must read again and show the saved request.
   if(loseReply)return route.abort('connectionreset');
   body={change_id:'change-1'};
  }
  else if(holder&&key===`GET ${api}/orders/v1/order-changes`)body={role:'business',items:items.map(item=>({...item,listing_id:null,can_answer:item.state==='asked',can_accept:true}))};
  else if(holder&&key===`POST ${api}/orders/v1/order-changes/change-1/answer`){
   const answer=request.postDataJSON();
   Object.assign(items[0],{state:answer.answer,reply:answer.reply,answered_at:'2026-11-30T04:00:00+00:00'});
   body={change_id:'change-1'};
  }
  else{status=503;body={error:{code:'unavailable',request_id:'support-test'}};}
  await route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
 });
}
async function fits(page:Page){
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth),'nothing runs off the side').toBeLessThanOrEqual(0);
}

for(const width of [1440,390])for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en,viewport={width,height:width===390?844:900};
 test(`a change is asked, answered and shown on the order at ${width} in ${locale} ${theme}`,async({page,context,browser,baseURL},info)=>{
  await page.setViewportSize(viewport);
  await chooseTheme(context,baseURL!,theme);
  const items:Item[]=[];
  await serve(page,'buyer',items,width===390);
  await page.goto(`/${locale}/orders/${ORDER}`);
  const main=page.locator('main');
  await main.getByLabel(t.askLabel).fill(ASK);
  await main.getByRole('button',{name:t.send}).click();
  await expect(main.getByText(t.asked,{exact:true})).toBeVisible();
  await expect(main.getByText(t.waiting)).toBeVisible();
  await fits(page);
  await page.screenshot({path:info.outputPath(`f48-buyer-asked-${width}-${locale}-${theme}.png`),fullPage:true,animations:'disabled'});

  const shop=await browser.newContext({baseURL,viewport});
  await chooseTheme(shop,baseURL!,theme);
  const desk=await shop.newPage();
  await serve(desk,'business',items);
  await desk.goto(`/${locale}/business/job-changes`);
  const queue=desk.locator('main');
  await expect(queue.getByText(ASK)).toBeVisible();
  await queue.getByLabel(t.replyLabel).fill(REPLY);
  await fits(desk);
  await desk.screenshot({path:info.outputPath(`f48-business-waiting-${width}-${locale}-${theme}.png`),fullPage:true,animations:'disabled'});
  await queue.getByRole('button',{name:t.accept}).click();
  await expect(queue.getByText(t.accepted,{exact:true})).toBeVisible();
  await expect(queue.getByRole('button',{name:t.accept})).toHaveCount(0);
  await shop.close();

  await page.reload();
  await expect(main.getByText(t.accepted,{exact:true})).toBeVisible();
  await expect(main.getByText(REPLY)).toBeVisible();
  await fits(page);
  await page.screenshot({path:info.outputPath(`f48-buyer-answered-${width}-${locale}-${theme}.png`),fullPage:true,animations:'disabled'});
 });
}
