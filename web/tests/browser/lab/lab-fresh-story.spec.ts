import {expect,test,type Browser,type Page} from '@playwright/test';
import {tourSteps} from '../../../features/lab/tour';

/*
 * "Start the story from the beginning": the Lab panel asks the demo for a fresh story run, resets the
 * tour to step 1, and from then on every sample tab and every step that names a record uses the run's
 * own people and records. Five browsers press it at once and each gets its own story, none sharing a
 * set or a watch with another; one browser pressing it twice starts again at step 1 each time. A
 * busy answer (429) or any other failure says so in plain words and keeps the old story.
 * The demo is answered in the browser here, handing each press its own run, so no service is started.
 * The key is a made-up one of the right shape and is never shown. Runs only where the Lab is drawn:
 * the Demo Lab look workflow serves the build with the Lab on.
 */

test.skip(process.env.BT_DEMO_LAB!=='on','the Lab is drawn only on the demo copy');

const api='/api/web/v1';
const MADE_UP_KEY=`made-up-key-${'0'.repeat(32)}`;
const START={en:'Start the story from the beginning',ar:'ابدأ القصة من البداية'} as const;
const LATER={en:'Too many new runs, try again in a few minutes',ar:'عدد كبير من المحاولات الجديدة، حاول بعد بضع دقائق'} as const;
const FAILED={en:'The story could not start, try again',ar:'تعذّر بدء القصة، حاول مرة أخرى'} as const;
const SETTING_UP={en:'Setting up your story…',ar:'جارٍ تجهيز قصتك…'} as const;
const RETRY={en:'Try again',ar:'حاول مرة أخرى'} as const;
const ids=tourSteps.map(step=>step.id);
const KINDS=['auctionWatch','buyNowWatch','offerWatch','rivalWatch','staffBusiness'] as const;
type Run={set:string;ids:Record<(typeof KINDS)[number],string>};

/** The demo's answer to each press: a new run with its own set and its own five records. */
function demo(){
 let made=0;
 const runs:Run[]=[];
 return {
  runs,
  /** The shop entries the Start published: the business and the sign-in it used. */
  profiles:[] as {business:string;bearer:string|undefined}[],
  fail:0 as number,
  /** While set, the demo takes its time: the setup is held until `release` is called. */
  hold:null as Promise<void>|null,
  next():Run{
   made+=1;
   const run:Run={set:`run-${made.toString(16).padStart(8,'0')}`,ids:Object.fromEntries(KINDS.map((kind,index)=>[kind,`0000000${index+1}-0000-4000-8000-${made.toString().padStart(12,'0')}`])) as Run['ids']};
   runs.push(run);
   return run;
  },
 };
}

async function serve(page:Page,server:ReturnType<typeof demo>){
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
  const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(key===`POST ${api}/identity/v1/accounts/refresh`)return json({error:{code:'unauthenticated',request_id:'lab-story'}},401);
  if(key===`POST ${api}/identity/v1/demo-entry/runs`){
   if(server.hold)await server.hold;
   if(server.fail===429)return json({error:{code:'try_later',request_id:'lab-story'}},429);
   if(server.fail)return json({error:{code:'unavailable',request_id:'lab-story'}},server.fail);
   const run=server.next();
   // The run's set and business, with the four watches the setup makes, answered together here.
   return json({set:run.set,business:run.ids.staffBusiness,ids:run.ids},201);
  }
  if(key===`POST ${api}/identity/v1/demo-entry/sessions`)return json({access_token:'made-up-token',token_type:'Bearer',expires_in:900},201);
  const made=/^POST \/api\/web\/v1\/catalog\/v1\/demo-runs\/(run-[0-9a-f]{8})\/watches$/.exec(key);
  if(made){const run=server.runs.find(item=>item.set===made[1]);return run?json(run.ids):json({error:{code:'not_found',request_id:'lab-story'}},404);}
  const profile=/^PUT \/api\/web\/v1\/service-operations\/v1\/directory\/businesses\/([0-9a-f-]{36})$/.exec(key);
  if(profile){server.profiles.push({business:profile[1],bearer:request.headers()['authorization']});return json({});}
  return json({error:{code:'unavailable',request_id:'lab-story'}},503);
 });
}

/** Tabs the Lab opens are noted instead of opened, so the check reads which set and page each opens. */
async function noteTabs(page:Page,key:string|null){
 await page.addInitScript(([held])=>{
  if(!sessionStorage.getItem('lab-story-check')){
   sessionStorage.setItem('lab-story-check','1');
   if(held)localStorage.setItem('bt-lab-key',held);
  }
  window.open=(href?:string|URL)=>{sessionStorage.setItem('lab-opened',String(href));return null;};
 },[key] as const);
}

async function freshBrowser(browser:Browser,locale:'en'|'ar',server:ReturnType<typeof demo>){
 const context=await browser.newContext({viewport:{width:1440,height:900}});
 const page=await context.newPage();
 await serve(page,server);
 await noteTabs(page,MADE_UP_KEY);
 await page.goto(`/${locale}/sample-tabs`);
 return page;
}

const keptRun=(page:Page)=>page.evaluate(()=>{const raw=localStorage.getItem('bt-lab-run');return raw?JSON.parse(raw) as {set:string;ids:Record<string,string>}:null;});

/** Stands the tour at one step and returns the opened tab's address, set and page. */
async function opensAt(page:Page,locale:'en'|'ar',id:string,order:string|null=null){
 await page.evaluate(([done,kept])=>{
  localStorage.setItem('bt-lab-progress',JSON.stringify({done,hidden:false,order:kept}));
  localStorage.removeItem('bt-lab-seat-waiting');
  sessionStorage.removeItem('lab-opened');
 },[ids.slice(0,ids.indexOf(id)),order] as const);
 await page.goto(`/${locale}/sample-tabs`);
 const step=page.locator('.lab-panel .lab-step[aria-current="step"]');
 await expect(step.locator('.lab-step-number')).toHaveText(String(ids.indexOf(id)+1));
 await step.locator('.lab-open button').click();
 await expect.poll(()=>page.evaluate(()=>sessionStorage.getItem('lab-opened')),{message:'the step opens a sample tab'}).not.toBeNull();
 const opened=await page.evaluate(()=>sessionStorage.getItem('lab-opened')??'');
 const hash=new URLSearchParams(new URL(opened,page.url()).hash.slice(1));
 return {set:hash.get('set'),role:hash.get('role'),next:hash.get('next')??''};
}

for(const locale of ['en','ar'] as const){
 test(`five browsers press Start the story at once and each gets its own story, in ${locale}`,async({browser},info)=>{
  test.setTimeout(180_000);
  const server=demo();
  const pages=await Promise.all([1,2,3,4,5].map(()=>freshBrowser(browser,locale,server)));
  await Promise.all(pages.map(page=>page.getByRole('button',{name:START[locale]}).click()));
  const kept=await Promise.all(pages.map(async page=>{
   await expect.poll(()=>keptRun(page),{message:'the press keeps a run in this browser'}).not.toBeNull();
   return (await keptRun(page))!;
  }));
  expect(new Set(kept.map(run=>run.set)).size,'five different sets').toBe(5);
  expect(kept.map(run=>server.profiles.filter(item=>item.business===run.ids.staffBusiness).length),'each run publishes its own shop once').toEqual([1,1,1,1,1]);
  expect(server.profiles.every(item=>item.bearer==='Bearer made-up-token'),'with the shop staff\'s own sign-in').toBe(true);
  for(const kind of KINDS)expect(new Set(kept.map(run=>run.ids[kind])).size,`five different ${kind} records`).toBe(5);
  for(const [index,page] of pages.entries()){
   const own=kept[index],others=kept.filter((_,other)=>other!==index);
   // Step 1: the run's own seller, who has not applied: the tour is at its first step.
   const seller=await opensAt(page,locale,'seller-applies');
   expect(seller.set,'the seller is the run\'s own').toBe(own.set);
   expect(seller.role).toBe('seller');
   // The steps that name a record open this run's record, never another run's.
   const bid=await opensAt(page,locale,'auction-bid');
   expect(bid.set).toBe(own.set);
   expect(bid.next).toContain(own.ids.auctionWatch);
   for(const other of others)expect(bid.next,'no other run\'s watch').not.toContain(other.ids.auctionWatch);
   // The shop opens the tour's own order as this run's staff business sees it, once the tour has an order.
   const shop=await opensAt(page,locale,'shop-sees-order','7f1d2c3b-4a5e-4b6c-8d7e-9f0a1b2c3d4e');
   expect(shop.set).toBe(own.set);
   expect(shop.next).toContain(own.ids.staffBusiness);
   // The operator stays the site's own.
   const operator=await opensAt(page,locale,'operator-approves-seller');
   expect(operator.set).toBe('demo');
  }
  await pages[0].screenshot({path:info.outputPath(`lab-fresh-story-${locale}.png`),animations:'disabled'});
  for(const page of pages)await page.context().close();
 });

 test(`one browser pressing it twice starts at step 1 each time, in ${locale}`,async({browser})=>{
  const server=demo();
  const page=await freshBrowser(browser,locale,server);
  const start=page.getByRole('button',{name:START[locale]});
  await page.evaluate(done=>localStorage.setItem('bt-lab-progress',JSON.stringify({done,hidden:false})),ids.slice(0,5));
  await page.goto(`/${locale}/sample-tabs`);
  await expect(page.locator('.lab-panel .lab-step[aria-current="step"] .lab-step-number'),'the tour stood at step 6').toHaveText('6');
  await start.click();
  await expect.poll(()=>keptRun(page)).not.toBeNull();
  const first=(await keptRun(page))!;
  await expect(page.locator('.lab-panel .lab-step[aria-current="step"] .lab-step-number'),'the first press starts at step 1').toHaveText('1');
  await page.evaluate(done=>localStorage.setItem('bt-lab-progress',JSON.stringify({done,hidden:false})),ids.slice(0,3));
  await page.goto(`/${locale}/sample-tabs`);
  await expect(page.locator('.lab-panel .lab-step[aria-current="step"] .lab-step-number')).toHaveText('4');
  await start.click();
  await expect.poll(async()=>(await keptRun(page))?.set).not.toBe(first.set);
  await expect(page.locator('.lab-panel .lab-step[aria-current="step"] .lab-step-number'),'the second press starts at step 1 too').toHaveText('1');
  await page.context().close();
 });

 test(`a busy or failed start says so and keeps the old story, in ${locale}`,async({browser},info)=>{
  const server=demo();
  const page=await freshBrowser(browser,locale,server);
  const start=page.locator('.lab-panel .lab-start button');
  await start.click();
  await expect.poll(()=>keptRun(page)).not.toBeNull();
  const old=(await keptRun(page))!;
  server.fail=429;
  await start.click();
  await expect(page.locator('.lab-panel').getByRole('status').filter({hasText:LATER[locale]})).toBeVisible();
  expect(await keptRun(page),'the old story is kept').toEqual(old);
  server.fail=500;
  await start.click();
  await expect(page.locator('.lab-panel').getByRole('status').filter({hasText:FAILED[locale]})).toBeVisible();
  expect(await keptRun(page),'the old story is kept').toEqual(old);
  await expect(start,'a failed start offers a retry').toHaveText(RETRY[locale]);
  await page.screenshot({path:info.outputPath(`lab-fresh-story-failed-${locale}.png`),animations:'disabled'});
  server.fail=0;
  await start.click();
  await expect.poll(async()=>(await keptRun(page))?.set,{message:'the retry starts a new story'}).not.toBe(old.set);
  await expect(page.locator('.lab-panel .lab-start').getByRole('status'),'the error is gone after the retry').toHaveCount(0);
  await expect(page.locator('body'),'the key is never shown').not.toContainText(MADE_UP_KEY);
  await page.context().close();
 });

 test(`while the story is being set up the Lab says so and keeps its button off, in ${locale}`,async({browser},info)=>{
  const server=demo();
  let release=()=>{};
  server.hold=new Promise<void>(resolve=>{release=resolve;});
  const page=await freshBrowser(browser,locale,server);
  const start=page.locator('.lab-panel .lab-start button');
  await start.click();
  await expect(page.locator('.lab-panel .lab-start').getByRole('status').filter({hasText:SETTING_UP[locale]}),'a plain waiting line').toBeVisible();
  await expect(start,'the button stays off while it works').toBeDisabled();
  expect(await keptRun(page),'nothing is kept before the set-up is done').toBeNull();
  await page.screenshot({path:info.outputPath(`lab-fresh-story-setting-up-${locale}.png`),animations:'disabled'});
  release();
  await expect.poll(()=>keptRun(page)).not.toBeNull();
  await expect(start).toBeEnabled();
  await expect(page.locator('.lab-panel .lab-start').getByRole('status')).toHaveCount(0);
  await page.context().close();
 });
}
