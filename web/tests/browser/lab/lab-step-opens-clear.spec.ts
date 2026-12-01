import {expect,test,type Page} from '@playwright/test';
import {tourSteps} from '../../../features/lab/tour';
import {guest} from '../../../features/lab/types';

/*
 * The How to try it panel floats over the page, so it must never sit on what a step asks you to
 * click. Pressing a step's button folds the panel to its Show how to try it button, in every tab,
 * so the page the step opens arrives whole; that button opens the panel again in one click.
 * Every step, in English and Arabic, at 1440 and 390. The key here is a made-up one of the right
 * shape. Nothing is signed in: tabs the Lab would open are noted instead of opened.
 * Runs only where the Lab is drawn: the Demo Lab look workflow serves the build with the Lab on.
 */

test.skip(process.env.BT_DEMO_LAB!=='on','the Lab is drawn only on the demo copy');

const api='/api/web/v1';
const NOW='2026-12-01T10:00:00Z';
const MADE_UP_KEY=`made-up-key-${'0'.repeat(32)}`;
const SHOW_HOW_TO={en:'Show how to try it',ar:'اعرض خطوات التجربة'} as const;
const ids=tourSteps.map(step=>step.id);
const before=(id:string)=>ids.slice(0,ids.indexOf(id));

/** A signed-out visitor: the watches list answers empty, anything else is an outage. */
async function serve(page:Page){
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
  const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(key===`POST ${api}/identity/v1/accounts/refresh`)return json({error:{code:'unauthenticated',request_id:'lab-clear'}},401);
  if(key===`GET ${api}/catalog/v1/discovery/watches`)return json({items:[],next_cursor:null,server_time:NOW});
  return json({error:{code:'unavailable',request_id:'lab-clear'}},503);
 });
}

/** The kit key is held, and tabs the Lab opens are noted instead of opened. */
async function noteTabs(page:Page){
 await page.addInitScript(key=>{
  if(!sessionStorage.getItem('lab-clear-check')){
   sessionStorage.setItem('lab-clear-check','1');
   localStorage.setItem('bt-lab-key',key);
  }
  window.open=(href?:string|URL)=>{sessionStorage.setItem('lab-opened',String(href));return null;};
 },MADE_UP_KEY);
}

/** The tour stands at one step with the panel open, on the kit page, which no step's page is. */
async function standAt(page:Page,locale:'en'|'ar',id:string){
 await page.evaluate(done=>{
  localStorage.setItem('bt-lab-progress',JSON.stringify({done,hidden:false}));
  localStorage.removeItem('bt-lab-seat-waiting');
  sessionStorage.removeItem('lab-opened');
 },before(id));
 await page.goto(`/${locale}/sample-tabs`);
 const step=page.locator('.lab-panel .lab-step[aria-current="step"]');
 await expect(step.locator('.lab-step-number'),`the tour stands at ${id}`).toHaveText(String(ids.indexOf(id)+1));
 return step;
}

for(const locale of ['en','ar'] as const)for(const [width,height] of [[1440,900],[390,844]] as const){
 test(`every step's button folds the panel so its page arrives whole, in ${locale} at ${width}`,async({page},info)=>{
  test.setTimeout(300_000);
  await page.setViewportSize({width,height});
  await serve(page);
  await noteTabs(page);
  await page.goto(`/${locale}/sample-tabs`);
  const covered:string[]=[];
  for(const id of ids){
   const step=await standAt(page,locale,id);
   await step.locator('.lab-open button').click();
   const stepOf=tourSteps.find(each=>each.id===id)!;
   // A step anyone can do opens its page in this tab; let it arrive before reading.
   if(stepOf.sample===guest)await expect(page,`step ${id} opens here`).toHaveURL(url=>url.pathname===`/${locale}${stepOf.path.split('?')[0]}`);
   // The step's page opens here (a step anyone can do) or in the person's tab; either way the
   // folded state is shared by every tab, so the page arrives with the panel folded.
   const reopen=page.locator('.lab-reopen');
   try{
    await expect(page.locator('.lab-panel'),`step ${id}: the panel folds`).toHaveCount(0,{timeout:2_000});
    await expect(reopen,`step ${id}: one button opens the panel again`).toHaveText(SHOW_HOW_TO[locale]);
    expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('bt-lab-progress')??'{}').hidden),`step ${id}: every tab folds it`).toBe(true);
   }catch{
    covered.push(id);
    continue;
   }
   if(id===ids[ids.length-1]){
    await page.screenshot({path:info.outputPath(`lab-step-opens-clear-${locale}-${width}.png`),animations:'disabled'});
    await reopen.click();
    await expect(page.locator('.lab-panel'),'the panel opens again in one click').toBeVisible();
   }
  }
  expect(covered,'steps whose page arrives under the open panel').toEqual([]);
 });
}
