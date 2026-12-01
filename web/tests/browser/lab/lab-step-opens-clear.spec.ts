import {expect,test,type Page} from '@playwright/test';
import {tourSteps} from '../../../features/lab/tour';
import {guest} from '../../../features/lab/types';

/*
 * The How to try it panel floats over the page, so it must never sit on what a step asks you to
 * click. Pressing a step's button folds the panel to its Show how to try it button, in every tab,
 * so the page the step opens arrives whole; that button opens the panel again in one click, and
 * the panel then still stands on the step whose button was pressed last, with its line to read,
 * even once reaching that page has ticked it.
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

type Box={left:number;top:number;right:number;bottom:number};
type Cover={lab:string;target:string;text:string};

/** Every place where a part of the Lab lies over something of the page a visitor may need (the
 * same reading as lab-room.spec.ts). It reads the frame and every card and control, so it holds
 * for any page a step opens, wherever that page puts its choosers and buttons. */
function covers(page:Page){
 return page.evaluate(()=>{
  const lab=[...document.querySelectorAll<HTMLElement>('.lab-panel, .lab-launcher, .lab-reopen, .lab-bar')];
  const content=document.querySelector('.bt-shell-content');
  const view={left:0,top:0,right:innerWidth,bottom:innerHeight};
  const cut=(a:Box,b:Box):Box=>({left:Math.max(a.left,b.left),top:Math.max(a.top,b.top),right:Math.min(a.right,b.right),bottom:Math.min(a.bottom,b.bottom)});
  const some=(box:Box)=>box.right-box.left>0.5&&box.bottom-box.top>0.5;
  const targets=[...document.querySelectorAll<HTMLElement>([
   '.bt-shell-rail :is(a, button)','.bt-shell-topbar :is(a, button)','.bt-shell-dock :is(a, button)',
   '.bt-shell-content .bt-card','.bt-shell-content :is(a, button, select, input, textarea)','.bt-demo-footer',
  ].join(', '))].filter(node=>!node.closest('.lab')&&node.getClientRects().length>0);
  const found:Cover[]=[];
  for(const target of targets){
   let seen=cut(target.getBoundingClientRect(),view);
   if(content?.contains(target))seen=cut(seen,content.getBoundingClientRect());
   if(!some(seen))continue;
   for(const part of lab)if(some(cut(seen,part.getBoundingClientRect())))found.push({lab:part.className,target:target.className||target.tagName,text:(target.textContent??'').trim().slice(0,60)});
  }
  return found;
 });
}

for(const locale of ['en','ar'] as const)for(const [width,height] of [[1440,900],[390,844]] as const){
 test(`every step's button folds the panel so its page arrives whole, in ${locale} at ${width}`,async({page},info)=>{
  test.setTimeout(300_000);
  await page.setViewportSize({width,height});
  await serve(page);
  await noteTabs(page);
  await page.goto(`/${locale}/sample-tabs`);
  const covered:string[]=[],silent:string[]=[];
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
    expect(await covers(page),`step ${id}: nothing of the page is under the Lab`).toEqual([]);
   }catch{
    covered.push(id);
    continue;
   }
   // The step's page ticks it once reached, as the person's tab would here. Opened again, the
   // panel still stands on the step whose button was pressed last, with its line to read, until
   // another step's button is pressed.
   await page.evaluate(done=>{
    const value=JSON.parse(localStorage.getItem('bt-lab-progress')??'{}');
    if(!value.done.includes(done))value.done=[...value.done,done];
    localStorage.setItem('bt-lab-progress',JSON.stringify(value));
   },id);
   if(id===ids[ids.length-1])await page.screenshot({path:info.outputPath(`lab-step-opens-clear-${locale}-${width}.png`),animations:'disabled'});
   await reopen.click();
   await expect(page.locator('.lab-panel'),`step ${id}: the panel opens again in one click`).toBeVisible();
   const line=stepOf.line[locale];
   try{
    await expect(page.locator('.lab-panel .lab-line').filter({hasText:line}).first(),`step ${id}: its line is still there to read`).toBeVisible({timeout:2_000});
   }catch{
    silent.push(id);
   }
  }
  expect.soft(covered,'steps whose page arrives under the open panel').toEqual([]);
  expect(silent,'steps whose line is gone once the panel opens again').toEqual([]);
 });
}

/*
 * The page of step 27 itself, as the buyer's tab the button opens: the custom requests with the
 * Resume draft list, which the open panel covered at 1440 in the Lab walk. Once the button has
 * been pressed, the list and every other part of the page sit clear of the Lab.
 */
const BUYER='0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e';
const BRAND='6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c2d';
const DRAFT='3e4f5a6b-7c8d-4e9f-8a0b-1c2d3e4f5a6b';
const LAB_DRAFT='Sample watch for the Lab walk';
const buyer={
 access_token:'test-token',token_type:'Bearer',expires_in:900,
 account:{id:BUYER,email:'buyer.demo@example.test',display_name:'Test Buyer'},
 principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},
 access_fingerprint:'fingerprint-1',
};
const draft={id:DRAFT,revision:1,updated_at:'2026-12-01T09:00:00Z',status:'draft',approved:false,payment_authority:false,submitted_request_id:null,brand_id:BRAND,kind:'customization',watch_context:'owned_watch',watch_reference:LAB_DRAFT,scope_intent:'Engrave the caseback',notes:'',options:{}};

for(const locale of ['en','ar'] as const)for(const [width,height] of [[1440,900],[390,844]] as const){
 test(`after step 27's button the Resume draft list is clear of the Lab, in ${locale} at ${width}`,async({page},info)=>{
  await page.setViewportSize({width,height});
  // The buyer's sample sign-in answers, and the buyer has one unsent draft; anything else is an outage.
  await page.route('**/api/**',async route=>{
   const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
   const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
   if(key===`POST ${api}/identity/v1/demo-entry/sessions`)return json(buyer);
   if(key===`POST ${api}/identity/v1/accounts/refresh`)return json({error:{code:'unauthenticated',request_id:'lab-clear'}},401);
   if(key===`GET ${api}/catalog/v1/request-drafts`)return json({items:[draft],total:1,next_cursor:null});
   return json({error:{code:'unavailable',request_id:'lab-clear'}},503);
  });
  await noteTabs(page);
  await page.goto(`/${locale}/sample-tabs`);
  const step=await standAt(page,locale,'buyer-sends-brand-request');
  await step.locator('.lab-open button').click();
  await expect.poll(()=>page.evaluate(()=>sessionStorage.getItem('lab-opened')),{message:'the step opens the buyer tab'}).not.toBeNull();
  const opened=await page.evaluate(()=>sessionStorage.getItem('lab-opened')??'');
  // The buyer's tab, as the button opens it: it signs in and goes to the custom requests.
  await page.goto('about:blank');
  await page.goto(opened);
  await expect(page,'the buyer tab reaches the custom requests').toHaveURL(new RegExp(`/${locale}/custom-requests$`),{timeout:20_000});
  const listed=page.getByRole('button',{name:LAB_DRAFT,exact:true});
  await expect(listed,'the Lab walk draft is listed under Resume draft').toBeVisible();
  await expect(page.locator('.lab-panel'),'the panel is folded').toHaveCount(0);
  await listed.scrollIntoViewIfNeeded();
  expect(await covers(page),'nothing of the custom requests is under the Lab').toEqual([]);
  await page.screenshot({path:info.outputPath(`lab-step-opens-clear-27-${locale}-${width}.png`),animations:'disabled'});
 });
}
