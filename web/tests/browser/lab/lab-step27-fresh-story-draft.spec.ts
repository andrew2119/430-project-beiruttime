import {expect,test,type Page} from '@playwright/test';
import {tourSteps} from '../../../features/lab/tour';

/*
 * A story started with the Lab button has its own buyer, so step 27 must find that buyer's own
 * unsent draft "Sample watch for the Lab walk" under Resume draft, made from the design step 26
 * saved. When step 27 opens in a fresh story the Lab asks the demo for that draft once, and the
 * custom requests page lists it. With no saved design yet the Lab says so in one plain line.
 * The demo is answered in the browser here, so no service is started. The key is made up.
 * Runs only where the Lab is drawn.
 */

test.skip(process.env.BT_DEMO_LAB!=='on','the Lab is drawn only on the demo copy');

const api='/api/web/v1';
const MADE_UP_KEY=`made-up-key-${'0'.repeat(32)}`;
const BUYER='0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e';
const BRAND='6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c2d';
const DRAFT='3e4f5a6b-7c8d-4e9f-8a0b-1c2d3e4f5a6b';
const SET='run-0a1b2c3d';
const LAB_DRAFT='Sample watch for the Lab walk';
const words={
 en:{resume:'Resume draft',saveFirst:'Save your design first, then come back to this step'},
 ar:{resume:'استئناف المسودة',saveFirst:'احفظ تصميمك أولاً، ثم عد إلى هذه الخطوة'},
} as const;
const ids=tourSteps.map(step=>step.id);
const STEP='buyer-sends-brand-request';
const run={set:SET,ids:{auctionWatch:'00000001-0000-4000-8000-000000000001',buyNowWatch:'00000002-0000-4000-8000-000000000001',offerWatch:'00000003-0000-4000-8000-000000000001',rivalWatch:'00000004-0000-4000-8000-000000000001',staffBusiness:'00000005-0000-4000-8000-000000000001'}};
const session={
 access_token:'buyer-token',token_type:'Bearer',expires_in:900,
 account:{id:BUYER,email:'sample.buyer@example.test',display_name:'Test Buyer'},
 principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},
 access_fingerprint:'fingerprint-1',
};
const draft={id:DRAFT,revision:1,updated_at:'2026-12-01T09:00:00Z',status:'draft',approved:false,payment_authority:false,submitted_request_id:null,brand_id:BRAND,kind:'customization',watch_context:'owned_watch',watch_reference:LAB_DRAFT,scope_intent:'Engrave the caseback',notes:'',options:{}};

/** The demo as the fresh story's buyer meets it: the draft exists only once the Lab has asked for it with a saved design. */
function demo(designSaved:boolean){
 return {designSaved,asked:0,made:false,signedIn:false,openSessions:0,signedOut:0};
}

async function serve(page:Page,server:ReturnType<typeof demo>){
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
  const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(key===`POST ${api}/identity/v1/accounts/refresh`)return server.signedIn?json(session):json({error:{code:'unauthenticated',request_id:'lab-draft'}},401);
  if(key===`POST ${api}/identity/v1/demo-entry/sessions`){server.openSessions+=1;return json({access_token:'buyer-token',token_type:'Bearer',expires_in:900},201);}
  if(key===`POST ${api}/identity/v1/accounts/logout`){server.openSessions-=1;server.signedOut+=1;return json({signed_out:true});}
  if(key===`POST ${api}/orders/v1/demo-runs/${SET}/sale`)return json({order_id:'order-1',watch_id:'watch-1',created:true});
  if(key===`POST ${api}/catalog/v1/demo-runs/${SET}/request-draft`){
   server.asked+=1;
   if(!server.designSaved)return json({error:{code:'try_later',request_id:'lab-draft'}},409);
   server.made=true;
   return json({draft_id:DRAFT,path:`/custom-requests?draft=${DRAFT}`,created:server.asked===1});
  }
  if(key===`GET ${api}/catalog/v1/request-drafts`)return json({items:server.made?[draft]:[],total:server.made?1:0,next_cursor:null});
  if(key===`GET ${api}/eligibility/v1/consents`)return json({consents:[]});
  return json({error:{code:'unavailable',request_id:'lab-draft'}},503);
 });
 await page.addInitScript(([key,kept,done])=>{
  if(!sessionStorage.getItem('lab-draft-check')){
   sessionStorage.setItem('lab-draft-check','1');
   localStorage.setItem('bt-lab-key',key as string);
   localStorage.setItem('bt-lab-run',kept as string);
   localStorage.setItem('bt-lab-progress',JSON.stringify({done,hidden:false}));
  }
  window.open=()=>null;
 },[MADE_UP_KEY,JSON.stringify(run),ids.slice(0,ids.indexOf(STEP))] as const);
}

for(const locale of ['en','ar'] as const){
 const t=words[locale];

 test(`a fresh story's step 27 shows the buyer's own draft under Resume draft, in ${locale}`,async({page},info)=>{
  const server=demo(true);
  await page.setViewportSize({width:1440,height:900});
  await serve(page,server);
  await page.goto(`/${locale}/sample-tabs`);
  await expect(page.locator('.lab-panel .lab-step[aria-current="step"] .lab-step-number')).toHaveText(String(ids.indexOf(STEP)+1));
  await expect.poll(()=>server.asked,{message:'step 27 asks the demo for the run\'s draft'}).toBe(1);
  await page.waitForTimeout(1500);
  expect(server.asked,'it asks once').toBe(1);
  expect(server.signedOut,'the throwaway sign-in is ended').toBe(1);
  expect(server.openSessions,'no throwaway sign-in is left behind').toBe(0);
  server.signedIn=true;
  await page.goto(`/${locale}/custom-requests`);
  await expect(page.getByRole('list',{name:t.resume,exact:true}).getByRole('button',{name:LAB_DRAFT,exact:true}),'the draft is listed under Resume draft').toBeVisible({timeout:20_000});
  await page.screenshot({path:info.outputPath(`lab-step27-fresh-story-draft-${locale}.png`),animations:'disabled'});
 });

 test(`with no saved design step 27 says to save one first, in ${locale}`,async({page},info)=>{
  const server=demo(false);
  await page.setViewportSize({width:1440,height:900});
  await serve(page,server);
  await page.goto(`/${locale}/sample-tabs`);
  await expect(page.locator('.lab-panel').getByText(t.saveFirst,{exact:true}),'one plain line').toBeVisible({timeout:20_000});
  await page.screenshot({path:info.outputPath(`lab-step27-save-first-${locale}.png`),animations:'disabled'});
 });
}
