import {expect,test,type Page} from '@playwright/test';

/*
 * Step 28 of the Lab: the brand approver chooses who handles a request and press Save these people.
 * A save that works must show only its true outcome: the Saving line while it runs, then Saved.
 * It must never first say "We could not confirm the choice yet" (which belongs to a save that
 * really could not be confirmed). A save that does fail to confirm still says so.
 * A request whose people cannot be read for a moment (the service says unavailable) gets its people
 * list by itself, with nobody pressing Reload, so the person going on to step 29 has chosen them.
 * In English and Arabic, at 1440 and 390.
 */

const api='/api/web/v1';
const BRAND='3d2c1b0a-9f8e-4d7c-8b6a-5f4e3d2c1b0a',BRAND_ORG='2b1a0f9e-8d7c-4b6a-9f5e-4d3c2b1a0f9e';
const STAFF='6c1e4d2f-3b5a-4c7d-9e8f-1a2b3c4d5e6f',BUYER='0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e';
const P1='11111111-1111-4111-8111-111111111111',P2='22222222-2222-4222-8222-222222222222',P3='33333333-3333-4333-8333-333333333333';
const REQUEST='4f1a2f5f-f8ed-41e2-b38d-b0896ce91513',WATCH='b05dce85-b8c7-49ff-8b64-ca01b9c8a088',DRAFT='3e4f5a6b-7c8d-4e9f-8a0b-1c2d3e4f5a6b';
const words={
 en:{save:'Save these people',saving:'Saving your choice',saved:'Saved',unconfirmed:'We could not confirm the choice yet',teamLost:'Your team could not be loaded. Try again.'},
 ar:{save:'احفظ هؤلاء الأشخاص',saving:'جارٍ حفظ اختيارك',saved:'تم الحفظ',unconfirmed:'تعذّر تأكيد الاختيار بعد',teamLost:'تعذّر تحميل فريقك. أعد المحاولة.'},
} as const;
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:STAFF,email:'staff.demo@example.test',display_name:'Test Staff'},principal:{actor:{subject_id:STAFF,session_id:'session-1',organization_id:BRAND_ORG},roles:['brand'],permissions:[],organizations:[BRAND_ORG],organization_grants:[{organization_id:BRAND_ORG,roles:['brand'],permissions:[]}]},access_fingerprint:'fingerprint-1'};
const part=(n:number)=>({option_id:`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`,option_revision:1,definition:{label:{en:'Sample part',ar:'قطعة تجريبية'}}});
const request={id:REQUEST,draft_id:DRAFT,revision:1,buyer_id:BUYER,brand_id:BRAND,status:'submitted',configuration_digest:'a'.repeat(64),watch_context:'owned_watch',watch_reference:'Sample watch',scope_intent:'Engrave the caseback',notes:'',created_at:'2026-12-01T10:00:00Z',configuration:{brand_id:BRAND,base_model:'Sample base',caliber:'Sample caliber',reference_ids:[],movement_mounting:{case:'c',dial:'d',hands:'h',functions:[]},selections:{color:part(10),material:part(11),dial:part(12),sophistication:part(13),movement:part(14)}}};
const candidates=[{subject_id:P1,display_name:'Hana Sleiman'},{subject_id:P2,display_name:'Rami Haddad'},{subject_id:P3,display_name:'Nadim Azar'}];
const chosen={assessor_id:P1,approver_id:P2,quality_reviewer_id:P3,recovery_operator_id:P1};
const current=(assigned:boolean)=>({request_id:REQUEST,buyer_id:BUYER,watch_context:'owned_watch',request_revision:1,binding_revision:1,watch_id:WATCH,candidates,...chosen,assignment:assigned?{operation_id:'op-1',state:'assigned',reason:null,...chosen}:null});

/** Brand staff are signed in with one request whose people are picked; the save answers as told. */
async function serve(page:Page,save:'works'|'fails',unreadable=0,unreadableAfterSave=0){
 let assigned=false,reads=0,lateFailures=unreadableAfterSave;
 const release:{go:()=>void}={go:()=>{}};
 const held=new Promise<void>(resolve=>{release.go=resolve;});
 await page.route('**/api/**',async route=>{
  const request_=route.request(),url=new URL(request_.url()),key=`${request_.method()} ${url.pathname}`;
  const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(key===`POST ${api}/identity/v1/accounts/refresh`)return json(session);
  if(key===`GET ${api}/identity/v1/businesses/${BRAND_ORG}`)return json({id:BRAND_ORG,public_name:'Sample Brand',kind:'brand',capabilities:['customization'],state:'active',revision:1,sample:true,platform_onboarded:true,authenticated_business:true,independent_watch_authentication_required:false});
  if(key===`GET ${api}/catalog/v1/customization-requests`)return json({items:[request],next_cursor:null});
  if(key===`GET ${api}/catalog/v1/customization-requests/${REQUEST}/decision`)return json({status:'not_decided',execution_authority:false});
  // The server's answer while no assessment stands yet: the page shows it as prerequisites.
  if(key===`GET ${api}/catalog/v1/customization-requests/${REQUEST}/decision-readiness`)return json({error:{code:'stale_scope',request_id:'lab-28'}},409);
  if(key===`GET ${api}/service-operations/v1/customization-assignments/${REQUEST}`){
   // The service can answer "unavailable" for a moment when many requests load at once.
   if(++reads<=unreadable)return json({error:{code:'unavailable',request_id:'lab-28'}},503);
   if(assigned&&lateFailures-->0)return json({error:{code:'unavailable',request_id:'lab-28'}},503);
   return json(current(assigned));
  }
  if(key===`POST ${api}/service-operations/v1/customization-assignments/${REQUEST}`){
   await held;
   if(save==='fails')return json({error:{code:'unavailable',request_id:'lab-28'}},503);
   assigned=true;
   return json({operation_id:'op-1',state:'assigned',reason:null,...chosen});
  }
  return json({error:{code:'unavailable',request_id:'lab-28'}},503);
 });
 return release;
}

for(const locale of ['en','ar'] as const){
 const t=words[locale];

 test(`a save that works shows Saving then Saved and never says the choice could not be confirmed, in ${locale}`,async({page})=>{
  await page.addInitScript(phrase=>{
   (window as unknown as {__said:number}).__said=0;
   new MutationObserver(()=>{if(document.body?.innerText.includes(phrase))(window as unknown as {__said:number}).__said++;}).observe(document,{subtree:true,childList:true,characterData:true});
  },t.unconfirmed);
  await page.setViewportSize({width:1440,height:900});
  const release=await serve(page,'works');
  await page.goto(`/${locale}/business/customizations`);
  const button=page.getByRole('button',{name:t.save,exact:true});
  await expect(button,'the people are picked and the save is offered').toBeEnabled({timeout:20_000});
  await button.click();
  // The save is on its way: the page says it is saving, and nothing about a failure.
  await expect(page.getByText(t.saving,{exact:true}),'the save is shown as running').toBeVisible();
  await expect(page.getByText(t.unconfirmed),'no failure wording while a save is still running').toHaveCount(0);
  release.go();
  await expect(page.getByText(t.saved,{exact:true}),'the true outcome shows').toBeVisible({timeout:20_000});
  await expect(page.getByText(t.unconfirmed),'no failure wording after it either').toHaveCount(0);
  expect(await page.evaluate(()=>(window as unknown as {__said:number}).__said),'the failure wording never showed, not even for a moment').toBe(0);
 });

 test(`a save that cannot be confirmed still says so, in ${locale}`,async({page})=>{
  await page.setViewportSize({width:1440,height:900});
  const release=await serve(page,'fails');
  await page.goto(`/${locale}/business/customizations`);
  const button=page.getByRole('button',{name:t.save,exact:true});
  await expect(button).toBeEnabled({timeout:20_000});
  await button.click();
  release.go();
  await expect(page.getByText(t.unconfirmed).first(),'a real failure to confirm says so').toBeVisible({timeout:20_000});
  await expect(page.getByText(t.saved,{exact:true}),'a failed save is never shown as Saved').toHaveCount(0);
 });
}

for(const locale of ['en','ar'] as const)for(const [width,height] of [[1440,900],[390,844]] as const){
 const t=words[locale];
 test(`people that cannot be read for a moment load by themselves, in ${locale} at ${width}`,async({page})=>{
  await page.setViewportSize({width,height});
  const release=await serve(page,'works',2);
  release.go();
  await page.goto(`/${locale}/business/customizations`);
  const button=page.getByRole('button',{name:t.save,exact:true});
  await expect(button,'the people list arrives with nobody pressing Reload').toBeEnabled({timeout:20_000});
  await expect(page.getByText(t.teamLost),'no load failure is left on the page').toHaveCount(0);
  await button.click();
  await expect(page.getByText(t.saved,{exact:true})).toBeVisible({timeout:20_000});
 });
}

for(const locale of ['en','ar'] as const){
 const t=words[locale];
 test(`a people read that failed and recovered earlier still gets its full set of tries after a save, in ${locale}`,async({page})=>{
  test.setTimeout(90_000);
  await page.setViewportSize({width:1440,height:900});
  // Two unavailable answers at the start, then the people; after the save three more, then the saved choice.
  const release=await serve(page,'works',2,3);
  release.go();
  await page.goto(`/${locale}/business/customizations`);
  const button=page.getByRole('button',{name:t.save,exact:true});
  await expect(button,'the people list arrives by itself').toBeEnabled({timeout:20_000});
  await button.click();
  // The refresh after the save meets the same short outage; it is tried again as many times as any first read.
  await expect(page.getByText(t.saved,{exact:true}),'the saved choice shows once the service answers again').toBeVisible({timeout:40_000});
  await expect(page.getByText(t.teamLost),'no load failure is left on the page').toHaveCount(0);
 });
}
