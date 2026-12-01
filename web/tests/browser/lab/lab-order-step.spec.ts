import {expect,test,type Page} from '@playwright/test';

/*
 * Lab step 11 (the shop sees the order) opens the paid order the tour itself made, as the shop
 * staff of the business that sold it, never a directory of businesses. The order is the one the
 * buyer reached after Buy Now (step 9); the step's button opens that order's own page.
 * The key and the order here are made up, of the right shape. Nothing is signed in: the check
 * reads where the step's button sends the staff tab.
 * Runs only where the Lab is drawn: the Demo Lab look workflow serves the build with the Lab on.
 */

test.skip(process.env.BT_DEMO_LAB!=='on','the Lab is drawn only on the demo copy');

const api='/api/web/v1';
const NOW='2026-11-28T10:00:00Z';
const MADE_UP_KEY=`made-up-key-${'0'.repeat(32)}`;
const MADE_UP_ORDER='0b7e5d1c-4a3f-4e2b-9c8d-7f6a5b4c3d2e';
/** The demo staff's own business, which sells the tour's Buy Now watch. */
const STAFF_BUSINESS='5a39864f-1ad9-5383-9a7b-d4f2e2425f0e';
const BEFORE_BUY_NOW=['seller-applies','operator-approves-seller','seller-sees-approval','browse-watches','watch-page','auction-bid','auction-outbid','auction-outbid-notice'];

/** A signed-out visitor: the watches list answers empty, anything else is an outage. */
async function serve(page:Page){
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
  const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(key===`POST ${api}/identity/v1/accounts/refresh`)return json({error:{code:'unauthenticated',request_id:'lab-order'}},401);
  if(key===`GET ${api}/catalog/v1/discovery/watches`)return json({items:[],next_cursor:null,server_time:NOW});
  return json({error:{code:'unavailable',request_id:'lab-order'}},503);
 });
}

/** The kit key is in this browser and the tour stands just before Buy Now. Tabs the Lab opens
 * are noted instead of opened, so the check reads the page the staff tab would show. */
async function arrive(page:Page){
 await page.addInitScript(([key,done])=>{
  if(!sessionStorage.getItem('lab-order-check')){
   sessionStorage.setItem('lab-order-check','1');
   localStorage.setItem('bt-lab-key',key);
   localStorage.setItem('bt-lab-progress',JSON.stringify({done,hidden:false}));
  }
  window.open=(href?:string|URL)=>{sessionStorage.setItem('lab-opened',String(href));return null;};
 },[MADE_UP_KEY,BEFORE_BUY_NOW] as const);
}

for(const locale of ['en','ar'] as const){
 test(`step 11 opens the paid order the tour made, as the shop that sold it, in ${locale}`,async({page},info)=>{
  await page.setViewportSize({width:1440,height:900});
  await serve(page);
  await arrive(page);
  // Buy Now lands the buyer on the new order's page, which ticks step 9.
  await page.goto(`/${locale}/orders/${MADE_UP_ORDER}`);
  await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('bt-lab-progress')??'{}').done?.includes('buy-now')),{message:'reaching the new order ticks Buy Now'}).toBe(true);
  // The practice payment ticks step 10 in the buyer's tab; here it is marked done as that tab would.
  await page.evaluate(()=>{const value=JSON.parse(localStorage.getItem('bt-lab-progress')??'{}');value.done=[...value.done,'simulated-payment'];localStorage.setItem('bt-lab-progress',JSON.stringify(value));});
  await page.goto(`/${locale}/watches`);
  const panel=page.locator('.lab-panel');
  await expect(panel).toBeVisible();
  const step=panel.locator('.lab-step[aria-current="step"]');
  await expect(step.locator('.lab-step-number')).toHaveText('11');
  await step.locator('.lab-open button').click();
  await expect.poll(()=>page.evaluate(()=>sessionStorage.getItem('lab-opened')),{message:'the step opens the staff tab'}).not.toBeNull();
  const opened=await page.evaluate(()=>sessionStorage.getItem('lab-opened')??'');
  const sent=new URLSearchParams(new URL(opened,page.url()).hash.slice(1));
  expect(sent.get('role'),'the staff tab').toBe('staff');
  expect(sent.get('next'),'the paid order, as its shop').toBe(`/orders/${MADE_UP_ORDER}?organization_id=${STAFF_BUSINESS}`);
  await page.screenshot({path:info.outputPath(`lab-order-step-${locale}.png`),animations:'disabled'});
 });
}
