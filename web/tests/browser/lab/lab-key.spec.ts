import {expect,test,type Page} from '@playwright/test';

/*
 * The Lab's step buttons need the kit key in this browser. A visitor who first arrives by a
 * sample role link (the kit opens one per role) carries the key in that link, so the Lab keeps it
 * and every step button shows. A visitor on the plain address has no key: the step tells them the
 * one thing to do. The key here is a made-up one of the right shape, never a real key.
 * Runs only where the Lab is drawn: the Demo Lab look workflow serves the build with the Lab on.
 */

test.skip(process.env.BT_DEMO_LAB!=='on','the Lab is drawn only on the demo copy');

const api='/api/web/v1';
const NOW='2026-11-28T10:00:00Z';
const MADE_UP_KEY=`made-up-key-${'0'.repeat(32)}`;
const ACTION={
 en:'Open the demo kit link once in this browser to turn on the step buttons.',
 ar:'افتح رابط العرض مرة واحدة في هذا المتصفح لتعمل أزرار الخطوات.',
} as const;
const OPEN={en:'Open this page',ar:'افتح هذه الصفحة'} as const;

/** A signed-out visitor: the watches list answers empty, anything else is an outage. */
async function serve(page:Page){
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
  const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(key===`POST ${api}/identity/v1/accounts/refresh`)return json({error:{code:'unauthenticated',request_id:'lab-key'}},401);
  if(key===`GET ${api}/catalog/v1/discovery/watches`)return json({items:[],next_cursor:null,server_time:NOW});
  return json({error:{code:'unavailable',request_id:'lab-key'}},503);
 });
}

/** The how to try it panel, opened if it starts hidden. */
async function panelOf(page:Page){
 const panel=page.locator('.lab-panel'),reopen=page.locator('.lab-reopen');
 await expect(panel.or(reopen).first(),'the Lab shows').toBeVisible();
 if(await reopen.isVisible())await reopen.click();
 await expect(panel,'the how to try it panel shows').toBeVisible();
 return panel;
}

for(const locale of ['en','ar'] as const){
 test(`a fresh browser opened from a role link keeps its key, so the step button shows in ${locale}`,async({page},info)=>{
  await page.setViewportSize({width:1440,height:900});
  await serve(page);
  await page.goto(`/${locale}/sample-tabs#set=demo&role=buyer&k=${MADE_UP_KEY}`);
  const panel=await panelOf(page);
  const step=panel.locator('.lab-step[aria-current="step"]');
  await expect(step.getByRole('button',{name:OPEN[locale]}),'the current step has its open button').toBeVisible();
  await expect(step.locator('.lab-note'),'no step asks for the kit link').toHaveCount(0);
  await page.screenshot({path:info.outputPath(`lab-key-role-link-${locale}.png`),animations:'disabled'});
 });

 test(`a fresh browser on the plain address is told how to turn on the step buttons in ${locale}`,async({page},info)=>{
  await page.setViewportSize({width:1440,height:900});
  await serve(page);
  await page.goto(`/${locale}/watches`);
  const panel=await panelOf(page);
  const step=panel.locator('.lab-step[aria-current="step"]');
  await expect(step.locator('.lab-note'),'the step says what to do').toHaveText(ACTION[locale]);
  await expect(step.getByRole('button',{name:OPEN[locale]}),'no open button without the key').toHaveCount(0);
  await page.screenshot({path:info.outputPath(`lab-key-plain-${locale}.png`),animations:'disabled'});
 });
}
