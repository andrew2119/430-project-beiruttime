import {expect,test,type Page} from '@playwright/test';
import {tourSteps} from '../../../features/lab/tour';

/*
 * Step 4, "Browse the watches", is done as a guest. Its button opens the watches in this tab, and
 * when this tab is a person's tab (here the seller's, signed in), the tab first stops being that
 * person: the seller's sign-in in this tab ends, the tab no longer answers the seller's steps, and
 * the watches open with nobody signed in. The key here is a made-up one of the right shape.
 * At 1440 and 390, in English and Arabic.
 * Runs only where the Lab is drawn: the Demo Lab look workflow serves the build with the Lab on.
 */

test.skip(process.env.BT_DEMO_LAB!=='on','the Lab is drawn only on the demo copy');

const api='/api/web/v1';
const NOW='2026-12-01T10:00:00Z';
const MADE_UP_KEY=`made-up-key-${'0'.repeat(32)}`;
const WATCH='0d4c8a52-6f1e-4b3a-9c7d-2e5f8a1b3c4d';
// A page other than the step's own, so arriving there never ticks the step.
const SELLER_PAGE=`/watches/${WATCH}`;
const SELLER='1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const session={
 access_token:'test-token',token_type:'Bearer',expires_in:900,
 account:{id:SELLER,email:'seller.demo@example.test',display_name:'Test Seller'},
 principal:{actor:{subject_id:SELLER,session_id:'session-1',organization_id:null},roles:['buyer','private_seller'],permissions:[],organizations:[],organization_grants:[]},
 access_fingerprint:'fingerprint-1',
};
// Only a signed-in visitor has an inbox in the site's menu (it comes with buying, which a private
// seller's account can do too).
const INBOX={en:'Inbox',ar:'الصندوق'} as const;
const ids=tourSteps.map(step=>step.id);
const STEP='browse-watches';

/** The seller's sample sign-in answers, and the watches list answers empty. Each sign-out is
 * noted with the tab slot it ends. Anything else is an outage the pages ride out. */
async function serve(page:Page){
 const asked={entries:0,logouts:[] as (string|null)[]};
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
  const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(key===`POST ${api}/identity/v1/demo-entry/sessions`){asked.entries++;return json(session);}
  if(key===`POST ${api}/identity/v1/accounts/logout`){asked.logouts.push(request.headers()['x-bt-session-slot']??null);return route.fulfill({status:204});}
  if(key===`POST ${api}/identity/v1/accounts/refresh`)return json({error:{code:'unauthenticated',request_id:'lab-guest'}},401);
  if(key===`GET ${api}/catalog/v1/discovery/watches`)return json({items:[],next_cursor:null,server_time:NOW});
  return json({error:{code:'unavailable',request_id:'lab-guest'}},503);
 });
 return asked;
}

for(const locale of ['en','ar'] as const)for(const [width,height] of [[1440,900],[390,844]] as const){
 test(`the guest step leaves the seller's tab as a guest, in ${locale} at ${width}`,async({page},info)=>{
  await page.setViewportSize({width,height});
  const asked=await serve(page);
  // The tour stands at the guest step, with the panel open.
  await page.addInitScript(done=>{
   if(sessionStorage.getItem('lab-guest-check'))return;
   sessionStorage.setItem('lab-guest-check','1');
   localStorage.setItem('bt-lab-progress',JSON.stringify({done,hidden:false}));
  },ids.slice(0,ids.indexOf(STEP)));
  // The seller's tab, as a step button opens it: it signs in and goes to the page it was opened for.
  await page.goto(`/${locale}/sample-tabs#${new URLSearchParams({set:'demo',role:'seller',k:MADE_UP_KEY,next:SELLER_PAGE})}`);
  await expect(page,'the seller tab reaches its page').toHaveURL(new RegExp(`/${locale}${SELLER_PAGE}$`),{timeout:20_000});
  const inbox=page.locator('.bt-shell-rail, .bt-shell-dock').getByText(INBOX[locale]);
  await expect(inbox.first(),'the seller tab is signed in').toBeVisible();
  const slot=await page.evaluate(()=>sessionStorage.getItem('bt-session-slot'));
  expect(slot,'the seller tab has its own slot').not.toBeNull();

  const step=page.locator('.lab-panel .lab-step[aria-current="step"]');
  await expect(step.locator('.lab-step-number')).toHaveText(String(ids.indexOf(STEP)+1));
  await step.locator('.lab-open button').click();

  await expect(page,'the watches open in this tab').toHaveURL(new RegExp(`/${locale}/watches$`));
  await expect(inbox,'nobody is signed in on the watches').toHaveCount(0);
  expect(asked.logouts,'the seller sign-in of this tab is ended').toEqual([slot]);
  expect(await page.evaluate(()=>sessionStorage.getItem('bt-sample-tab')),'the tab no longer holds the seller seat').toBeNull();
  // Give a late refresh or redraw time to land: the tab stays a guest.
  await page.waitForTimeout(1_500);
  await expect(inbox,'the tab stays a guest').toHaveCount(0);
  expect(asked.entries,'nothing signs the tab in again').toBe(1);
  await page.screenshot({path:info.outputPath(`lab-guest-step-${locale}-${width}.png`),animations:'disabled'});
 });
}
