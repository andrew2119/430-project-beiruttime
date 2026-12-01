import {expect,test,type Page} from '@playwright/test';

/*
 * The kit link works for a browser that is already signed in. The kit page reads its set from the
 * link and takes the link out of the address bar; when the sign-in is restored the site draws the
 * page again, and it must still show the set's sample tabs, never "this page shows no tabs without a
 * sample set". The sign-in here answers only once the kit has drawn, so the page is always drawn
 * twice. At 1440 and 390, in English and Arabic.
 * Runs only where the Lab is drawn: the Demo Lab look workflow serves the build with the Lab on.
 */

test.skip(process.env.BT_DEMO_LAB!=='on','the Lab is drawn only on the demo copy');

const api='/api/web/v1';
const BUYER='0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e';
const session={
 access_token:'test-token',token_type:'Bearer',expires_in:900,
 account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},
 principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},
 access_fingerprint:'fingerprint-1',
};
const NO_SET={
 en:'This page shows no tabs without a sample set.',
 ar:'لا تعرض هذه الصفحة أي علامة تبويب من دون مجموعة تجريبية.',
} as const;
// Only a signed-in visitor has an inbox in the site's menu.
const INBOX={en:'Inbox',ar:'الصندوق'} as const;

/** A signed-in buyer whose sign-in answers only when `release` is called; anything else is an
 * outage the page must ride out. */
function serve(page:Page){
 let release=()=>{};
 const answered=new Promise<void>(resolve=>{release=resolve;});
 return {release,ready:page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
  const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(key===`POST ${api}/identity/v1/accounts/refresh`){await answered;return json(session);}
  return json({error:{code:'unavailable',request_id:'kit-link'}},503);
 })};
}

for(const locale of ['en','ar'] as const)for(const [width,height] of [[1440,900],[390,844]] as const){
 test(`the kit link keeps its sample tabs once the sign-in is restored, in ${locale} at ${width}`,async({page},info)=>{
  await page.setViewportSize({width,height});
  const signIn=serve(page);
  await signIn.ready;
  await page.goto(`/${locale}/sample-tabs#set=demo`);
  const cards=page.locator('[data-sample-kit="demo"] .bt-card');
  await expect(cards.first(),'the kit shows its sample tabs').toBeVisible({timeout:20_000});
  signIn.release();
  await expect(page.locator('.bt-shell-rail, .bt-shell-dock').getByText(INBOX[locale]).first(),'the sign-in is restored').toBeVisible();
  // The site draws the page again right after the sign-in arrives; give that redraw time to land.
  await page.waitForTimeout(500);
  await expect(page.getByText(NO_SET[locale]),'the page never loses its set').toHaveCount(0);
  await expect(cards.first(),'the kit still shows its sample tabs').toBeVisible();
  await page.screenshot({path:info.outputPath(`kit-link-signed-in-${locale}-${width}.png`),animations:'disabled'});
 });
}
