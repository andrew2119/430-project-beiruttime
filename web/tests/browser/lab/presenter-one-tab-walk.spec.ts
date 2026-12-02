import {expect,test,type Page} from '@playwright/test';
import {tourSteps} from '../../../features/lab/tour';
import {guest} from '../../../features/lab/types';

/*
 * One-tab presenter mode: the whole story is walked in ONE browser tab, opened from the kit link.
 * Next signs the same tab in as the person the step needs and opens the step's page; Back and the
 * step list's jump do the same. The demo answers a second sign-in of the same person with "Too many
 * attempts", so this stand-in for Identity refuses any second entry of a set and role with that
 * answer. The walk (forward, Back, a jump, forward again to the end) must therefore sign each
 * person in exactly once and bring every later swap back through that person's kept session.
 * The panel names the step ("Step N of M"), the person ("You are now: ...") and the line.
 * Arrow keys and PageDown/PageUp move the steps, never while focus is in a box.
 * The key here is a made-up one of the right shape; nothing is real.
 * Runs only where the Lab is drawn: the Demo Lab look workflow serves the build with the Lab on.
 */

test.skip(process.env.BT_DEMO_LAB!=='on','the Lab is drawn only on the demo copy');

const api='/api/web/v1';
const MADE_UP_KEY=`made-up-key-${'0'.repeat(32)}`;
const ROLES:Record<string,string[]>={buyer:['buyer'],rival:['buyer'],seller:['private_seller'],staff:['dealer'],operator:['operator'],approver:['brand']};
const NOW='2026-11-28T10:00:00Z';
const PEOPLE={en:{buyer:'the buyer',seller:'the seller',staff:'the shop staff',operator:'the operator',rival:'the second buyer',approver:'the brand approver'},
 ar:{buyer:'المشتري',seller:'البائع',staff:'موظف المتجر',operator:'المشرف',rival:'المشتري الثاني',approver:'معتمِد العلامة التجارية'}} as const;
const STEP_OF={en:(at:number,of:number)=>`Step ${at} of ${of}`,ar:(at:number,of:number)=>`الخطوة ${at} من ${of}`} as const;
const TOO_MANY={en:'Too many attempts',ar:'محاولات كثيرة'} as const;
const total=tourSteps.length;

type Entered={slot:string;role:string};
/** Identity as the demo answers it: each set and role may be entered once; a kept session refreshes. */
async function serve(page:Page){
 const entered=new Map<string,Entered>();
 const bySlot=new Map<string,string>();
 const refused:string[]=[];
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
  const slot=request.headers()['x-bt-session-slot']??'';
  const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  const session=(role:string)=>({access_token:`test-${role}`,token_type:'Bearer',expires_in:900,
   account:{id:`00000000-0000-4000-8000-0000000000${role.length}0`,email:`${role}@example.test`,display_name:`Sample ${role}`},
   principal:{actor:{subject_id:`sub-${role}`,session_id:`session-${role}`,organization_id:null},roles:ROLES[role]??['buyer'],permissions:[],organizations:[],organization_grants:[]},
   access_fingerprint:`fingerprint-${role}`});
  if(key===`POST ${api}/identity/v1/demo-entry/sessions`){
   const {set,role}=JSON.parse(request.postData()??'{}') as {set:string;role:string};
   const id=`${set}:${role}`;
   if(entered.has(id)){refused.push(id);return json({error:{code:'try_later',request_id:'presenter'}},429);}
   entered.set(id,{slot,role});bySlot.set(slot,role);
   return json(session(role));
  }
  if(key===`POST ${api}/identity/v1/accounts/refresh`){
   const role=bySlot.get(slot);
   return role?json(session(role)):json({error:{code:'unauthenticated',request_id:'presenter'}},401);
  }
  if(key===`POST ${api}/identity/v1/accounts/logout`)return json({});
  if(key===`GET ${api}/catalog/v1/discovery/watches`)return json({items:[],next_cursor:null,server_time:NOW});
  return json({error:{code:'unavailable',request_id:'presenter'}},503);
 });
 return {entered,bySlot,refused};
}

const panel=(page:Page)=>page.locator('.lab-panel');
async function slotRole(page:Page,bySlot:Map<string,string>){
 const slot=await page.evaluate(()=>sessionStorage.getItem('bt-session-slot'));
 return slot?bySlot.get(slot)??null:null;
}
/** The tab stands at this step: panel count, the person named, the page and the person signed in. */
async function expectAt(page:Page,locale:'en'|'ar',bySlot:Map<string,string>,index:number){
 const step=tourSteps[index]!;
 await expect(panel(page).locator('[data-presenter-count]'),`the panel counts step ${index+1}`).toHaveText(STEP_OF[locale](index+1,total));
 const who=panel(page).locator('[data-presenter-now]');
 if(step.sample===guest)await expect(who).not.toContainText(PEOPLE[locale].buyer);
 else await expect(who,`step ${index+1} names its person`).toContainText(PEOPLE[locale][step.sample.role]);
 await expect.poll(()=>new URL(page.url()).pathname,{message:`step ${index+1} opens its page in this tab`,timeout:20_000}).toBe(`/${locale}${step.path}`);
 if(step.sample!==guest)await expect.poll(()=>slotRole(page,bySlot),{message:`step ${index+1} is signed in as its person`,timeout:20_000}).toBe(step.sample.role);
 await expect(page.getByText(TOO_MANY[locale])).toHaveCount(0);
}
const next=(page:Page)=>panel(page).locator('[data-presenter-next] button');
const back=(page:Page)=>panel(page).locator('[data-presenter-back] button');

for(const locale of ['en','ar'] as const){
 test(`the whole story walks in one tab, with Back and a jump, never signing a person in twice, in ${locale}`,async({page,context})=>{
  test.setTimeout(600_000);
  await page.setViewportSize({width:1440,height:900});
  const {entered,bySlot,refused}=await serve(page);
  let opened=0;
  context.on('page',()=>{opened++;});
  await page.goto(`/${locale}/sample-tabs#set=demo&k=${MADE_UP_KEY}`);
  // The kit link opens the presenter at step 1; the first press starts the story.
  await expect(panel(page).locator('[data-presenter-count]')).toHaveText(STEP_OF[locale](1,total));
  await next(page).click();
  await expectAt(page,locale,bySlot,0);
  // Forward through the first stretch, which already swaps people several times.
  const early=Math.min(9,total-1);
  for(let index=1;index<=early;index++){await next(page).click();await expectAt(page,locale,bySlot,index);}
  // Back three steps, each back through a kept session.
  for(let index=early-1;index>=early-3;index--){await back(page).click();await expectAt(page,locale,bySlot,index);}
  // The keys: never while typing in a box, then Next and Back by arrow and by clicker keys.
  await page.evaluate(()=>{const box=document.createElement('input');box.id='presenter-typing';document.body.append(box);box.focus();});
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('PageDown');
  await expectAt(page,locale,bySlot,early-3);
  await page.evaluate(()=>{(document.activeElement as HTMLElement).blur();document.getElementById('presenter-typing')?.remove();});
  await page.keyboard.press('ArrowRight');await expectAt(page,locale,bySlot,early-2);
  await page.keyboard.press('PageDown');await expectAt(page,locale,bySlot,early-1);
  await page.keyboard.press('PageUp');await expectAt(page,locale,bySlot,early-2);
  await page.keyboard.press('ArrowLeft');await expectAt(page,locale,bySlot,early-3);
  // A jump from the step list to a step far ahead, signing in as that step's person.
  const target=Math.floor(total*0.7);
  await panel(page).locator('[data-presenter-steps-toggle] button').click();
  await panel(page).locator(`[data-presenter-jump="${tourSteps[target]!.id}"] button`).click();
  await expectAt(page,locale,bySlot,target);
  // A reload resumes at the same step.
  await page.reload();
  await expect(panel(page).locator('[data-presenter-count]')).toHaveText(STEP_OF[locale](target+1,total));
  // Forward to the end of the story.
  for(let index=target+1;index<total;index++){await next(page).click();await expectAt(page,locale,bySlot,index);}
  // Back to the very first step and a jump to the middle: every swap reuses a person's session.
  await panel(page).locator('[data-presenter-steps-toggle] button').click();
  await panel(page).locator(`[data-presenter-jump="${tourSteps[0]!.id}"] button`).click();
  await expectAt(page,locale,bySlot,0);
  await panel(page).locator('[data-presenter-steps-toggle] button').click();
  await panel(page).locator(`[data-presenter-jump="${tourSteps[Math.floor(total/2)]!.id}"] button`).click();
  await expectAt(page,locale,bySlot,Math.floor(total/2));
  expect(refused,'no person was ever signed in a second time').toEqual([]);
  expect([...entered.keys()].sort(),'each person signed in once').toEqual([...new Set(tourSteps.flatMap(step=>step.sample===guest?[]:[`${step.sample.set}:${step.sample.role}`]))].sort());
  expect(opened,'presenter mode never opens another tab').toBe(0);
 });
}
