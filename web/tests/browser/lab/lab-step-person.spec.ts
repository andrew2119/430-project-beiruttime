import {expect,test,type Page} from '@playwright/test';
import {tourSteps} from '../../../features/lab/tour';

/*
 * Every Lab step names the person it runs as, and its button signs in as that same person: the
 * line says "As the buyer, ..." and the button opens the buyer's tab. A step anyone can do says
 * it needs no sign-in, and its button works in this tab even before the kit link was opened.
 * Step 16 says what the 3D watch shows: the chosen case, dial, finishing and engraving.
 * The key here is a made-up one of the right shape. Nothing is signed in: the check reads the
 * panel and where each button sends the tab.
 * Runs only where the Lab is drawn: the Demo Lab look workflow serves the build with the Lab on.
 */

test.skip(process.env.BT_DEMO_LAB!=='on','the Lab is drawn only on the demo copy');

const api='/api/web/v1';
const NOW='2026-11-28T10:00:00Z';
const MADE_UP_KEY=`made-up-key-${'0'.repeat(32)}`;
const SIGNED_IN_AS={en:'Opens signed in as ',ar:'تفتح بحساب '} as const;
const GUEST_SEAT={en:'Needs no sign-in: opens in this tab as a guest',ar:'لا تحتاج إلى تسجيل الدخول: تفتح في هذه النافذة كزائر'} as const;
const GUEST_LINE={en:'no sign-in needed',ar:'دون تسجيل الدخول'} as const;
const BUYER={en:'the buyer',ar:'المشتري'} as const;
const SHOWS_ALL={en:'case, dial, finishing and engraving',ar:'العلبة والميناء والتشطيب والنقش'} as const;
const ids=tourSteps.map(step=>step.id);
const before=(id:string)=>ids.slice(0,ids.indexOf(id));

/** A signed-out visitor: the watches list answers empty, anything else is an outage. */
async function serve(page:Page){
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
  const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(key===`POST ${api}/identity/v1/accounts/refresh`)return json({error:{code:'unauthenticated',request_id:'lab-person'}},401);
  if(key===`GET ${api}/catalog/v1/discovery/watches`)return json({items:[],next_cursor:null,server_time:NOW});
  return json({error:{code:'unavailable',request_id:'lab-person'}},503);
 });
}

/** Tabs the Lab opens are noted instead of opened, so the check reads which person each opens. */
async function noteTabs(page:Page,key:string|null){
 await page.addInitScript(([held])=>{
  if(!sessionStorage.getItem('lab-person-check')){
   sessionStorage.setItem('lab-person-check','1');
   if(held)localStorage.setItem('bt-lab-key',held);
  }
  window.open=(href?:string|URL)=>{sessionStorage.setItem('lab-opened',String(href));return null;};
 },[key] as const);
}

/** Shows the panel with the tour standing at one step and returns that step. The panel is read
 * on the kit page, which no step's page is, so arriving never ticks the step. A tab noted by an
 * earlier click never really opens, so its "on its way" mark is cleared: otherwise the next click
 * for the same person rightly waits for that tab instead of asking for a new one. */
async function standAt(page:Page,locale:'en'|'ar',id:string){
 await page.evaluate(done=>{
  localStorage.setItem('bt-lab-progress',JSON.stringify({done,hidden:false}));
  localStorage.removeItem('bt-lab-seat-waiting');
  sessionStorage.removeItem('lab-opened');
 },before(id));
 await page.goto(`/${locale}/sample-tabs`);
 const step=page.locator('.lab-panel .lab-step[aria-current="step"]');
 await expect(step.locator('.lab-step-number')).toHaveText(String(ids.indexOf(id)+1));
 return step;
}

/** The person the button of a step opens, read from the tab it asked for. */
async function openedRole(page:Page){
 await expect.poll(()=>page.evaluate(()=>sessionStorage.getItem('lab-opened')),{message:'the step opens a sample tab'}).not.toBeNull();
 const opened=await page.evaluate(()=>sessionStorage.getItem('lab-opened')??'');
 return new URLSearchParams(new URL(opened,page.url()).hash.slice(1)).get('role');
}

for(const locale of ['en','ar'] as const){
 test(`every Lab step names the person its button signs in as, in ${locale}`,async({page})=>{
  test.setTimeout(120_000);
  await page.setViewportSize({width:1440,height:900});
  await serve(page);
  await noteTabs(page,MADE_UP_KEY);
  await page.goto(`/${locale}/sample-tabs`);
  const missing:string[]=[];
  for(const id of ids){
   const step=await standAt(page,locale,id);
   const seat=(await step.locator('.lab-seat').innerText()).trim();
   const line=(await step.locator('.lab-line').innerText()).trim();
   await expect(step.locator('.lab-open button'),`step ${id} has its button`).toBeVisible();
   if(seat===GUEST_SEAT[locale]){
    if(!line.toLowerCase().includes(GUEST_LINE[locale]))missing.push(`${id}: a step with no sign-in says so in its line ("${line}")`);
    continue;
   }
   if(!seat.startsWith(SIGNED_IN_AS[locale])){missing.push(`${id}: the button names no person ("${seat}")`);continue;}
   const person=seat.slice(SIGNED_IN_AS[locale].length);
   const names=locale==='en'?line.toLowerCase().includes(`as ${person}`):line.includes(person);
   if(!names)missing.push(`${id}: the line does not name ${person} ("${line}")`);
  }
  expect(missing,'each step line names the person its button signs in as').toEqual([]);
 });

 test(`steps 15 and 16 run as the buyer, and step 16 names everything the 3D watch shows, in ${locale}`,async({page},info)=>{
  await page.setViewportSize({width:1440,height:900});
  await serve(page);
  await noteTabs(page,MADE_UP_KEY);
  await page.goto(`/${locale}/sample-tabs`);
  for(const id of ['personalize-options','personalize-3d']){
   const step=await standAt(page,locale,id);
   await expect(step.locator('.lab-seat')).toHaveText(`${SIGNED_IN_AS[locale]}${BUYER[locale]}`);
   await expect(step.locator('.lab-line')).toContainText(locale==='en'?`As ${BUYER.en}`:`بصفتك ${BUYER.ar}`);
   if(id==='personalize-3d'){
    await expect(step.locator('.lab-line')).toContainText(SHOWS_ALL[locale]);
    await page.screenshot({path:info.outputPath(`lab-step-person-16-${locale}.png`),animations:'disabled'});
   }
   await step.locator('.lab-open button').click();
   expect(await openedRole(page),`step ${id} signs in as the buyer`).toBe('buyer');
  }
 });

 test(`a step with no sign-in says so and opens in this tab without the kit link, in ${locale}`,async({page},info)=>{
  await page.setViewportSize({width:1440,height:900});
  await serve(page);
  await noteTabs(page,null);
  await page.goto(`/${locale}/sample-tabs`);
  const step=await standAt(page,locale,'browse-watches');
  await expect(step.locator('.lab-seat')).toHaveText(GUEST_SEAT[locale]);
  await expect(step.locator('.lab-line')).toContainText(locale==='en'?'As a guest':'كزائر');
  await page.screenshot({path:info.outputPath(`lab-step-person-guest-${locale}.png`),animations:'disabled'});
  await step.locator('.lab-open button').click();
  await expect(page,'the guest step opens its page in this tab').toHaveURL(new RegExp(`/${locale}/watches$`));
  expect(await page.evaluate(()=>sessionStorage.getItem('lab-opened')),'no sample tab opens').toBeNull();
 });
}
