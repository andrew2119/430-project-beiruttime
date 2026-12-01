import {expect,test,type Page} from '@playwright/test';

/*
 * A Lab step button opens a fresh tab signed in as the step's person, on the step's own page. The
 * tab signs in once: the site draws the page again when the sign-in arrives, and that second
 * drawing must not sign the tab out and in again or send it to the person's home page instead.
 * The tab stays on the step page, signed in, and never asks Identity to sign it out.
 * The key here is a made-up one of the right shape. At 1440 and 390, in English and Arabic.
 * Runs only where the Lab is drawn: the Demo Lab look workflow serves the build with the Lab on.
 */

test.skip(process.env.BT_DEMO_LAB!=='on','the Lab is drawn only on the demo copy');

const api='/api/web/v1';
const MADE_UP_KEY=`made-up-key-${'0'.repeat(32)}`;
const WATCH='0d4c8a52-6f1e-4b3a-9c7d-2e5f8a1b3c4d';
const STEP_PAGE=`/watches/${WATCH}`;
const BUYER='0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e';
const session={
 access_token:'test-token',token_type:'Bearer',expires_in:900,
 account:{id:BUYER,email:'buyer.demo@example.test',display_name:'Test Buyer'},
 principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},
 access_fingerprint:'fingerprint-1',
};
// Only a signed-in visitor has an inbox in the site's menu.
const INBOX={en:'Inbox',ar:'الصندوق'} as const;

/** The buyer's sample sign-in answers; every sign-out and sign-in is counted. Anything else is an
 * outage the step page must ride out. */
async function serve(page:Page){
 const asked={entries:0,logouts:0};
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
  const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(key===`POST ${api}/identity/v1/demo-entry/sessions`){asked.entries++;return json(session);}
  if(key===`POST ${api}/identity/v1/accounts/logout`){asked.logouts++;return route.fulfill({status:204});}
  if(key===`POST ${api}/identity/v1/accounts/refresh`)return json({error:{code:'unauthenticated',request_id:'fresh-tab'}},401);
  return json({error:{code:'unavailable',request_id:'fresh-tab'}},503);
 });
 return asked;
}

for(const locale of ['en','ar'] as const)for(const [width,height] of [[1440,900],[390,844]] as const){
 test(`a fresh tab from a step button stays on the step page, in ${locale} at ${width}`,async({page},info)=>{
  await page.setViewportSize({width,height});
  const asked=await serve(page);
  // The address a step button opens: the person, the key and the step page, all in the fragment.
  const fragment=new URLSearchParams({set:'demo',role:'buyer',k:MADE_UP_KEY,next:STEP_PAGE});
  await page.goto(`/${locale}/sample-tabs#${fragment}`);
  const stepPage=new RegExp(`/${locale}${STEP_PAGE}$`);
  await expect(page,'the tab reaches the step page').toHaveURL(stepPage,{timeout:20_000});
  await expect(page.locator('.bt-shell-rail, .bt-shell-dock').getByText(INBOX[locale]).first(),'the tab is signed in').toBeVisible();
  // The site draws the page again once the sign-in arrives; give anything that drawing starts time to land.
  await page.waitForTimeout(2_000);
  await expect(page,'the tab stays on the step page').toHaveURL(stepPage);
  await expect(page.locator('.bt-shell-rail, .bt-shell-dock').getByText(INBOX[locale]).first(),'the tab is still signed in').toBeVisible();
  expect(asked.logouts,'the tab never signs itself out').toBe(0);
  expect(asked.entries,'the tab signs in once').toBe(1);
  await page.screenshot({path:info.outputPath(`fresh-tab-stays-${locale}-${width}.png`),animations:'disabled'});
 });
}
