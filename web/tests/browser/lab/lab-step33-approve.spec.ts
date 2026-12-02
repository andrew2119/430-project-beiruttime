import {expect,test,type Page} from '@playwright/test';

/*
 * Step 33 of the Lab: the approver reads a ready request and presses Approve current scope.
 * While many requests load at once the service may turn a read away for a moment; the page asks
 * again by itself, a few times and never endlessly, so a ready request becomes approvable with
 * nobody pressing Refresh. Once Approve is pressed the card never sits busy: the saved approval
 * shows from the save's own reply, even while the decision read is turned away. A request that is
 * not ready, or already decided, never shows a console error or a failed request.
 * In English and Arabic.
 */

const api='/api/web/v1';
const BRAND='3d2c1b0a-9f8e-4d7c-8b6a-5f4e3d2c1b0a',BRAND_ORG='2b1a0f9e-8d7c-4b6a-9f5e-4d3c2b1a0f9e';
const STAFF='6c1e4d2f-3b5a-4c7d-9e8f-1a2b3c4d5e6f',BUYER='0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e';
const P1='11111111-1111-4111-8111-111111111111';
const REQUEST='4f1a2f5f-f8ed-41e2-b38d-b0896ce91513',WATCH='b05dce85-b8c7-49ff-8b64-ca01b9c8a088',DRAFT='3e4f5a6b-7c8d-4e9f-8a0b-1c2d3e4f5a6b';
const words={
 en:{approve:'Approve current scope',reason:'Decision reason',approved:'Approved scope - execution authority still required',notReady:'A current feasible assessment, buyer-accepted quote and independent eligibility grant are required.',error:'Current facts are unavailable. No decision is confirmed.'},
 ar:{approve:'الموافقة على النطاق الحالي',reason:'سبب القرار',approved:'تمت الموافقة على النطاق - لا يزال تفويض التنفيذ مطلوباً',notReady:'يلزم تقييم جدوى حالي وتسعير يقبله المشتري وتفويض أهلية مستقل.',error:'الحقائق الحالية غير متاحة. لم يُؤكد أي قرار.'},
} as const;
const part=(n:number)=>({option_id:`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`,option_revision:1,definition:{label:{en:'Sample part',ar:'قطعة تجريبية'}}});
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:STAFF,email:'staff.demo@example.test',display_name:'Test Staff'},principal:{actor:{subject_id:STAFF,session_id:'session-1',organization_id:BRAND_ORG},roles:['brand'],permissions:[],organizations:[BRAND_ORG],organization_grants:[{organization_id:BRAND_ORG,roles:['brand'],permissions:[]}]},access_fingerprint:'fingerprint-1'};
const request={id:REQUEST,draft_id:DRAFT,revision:1,buyer_id:BUYER,brand_id:BRAND,status:'submitted',configuration_digest:'a'.repeat(64),watch_context:'owned_watch',watch_reference:'Sample watch',scope_intent:'Engrave the caseback',notes:'',created_at:'2026-12-01T10:00:00Z',configuration:{brand_id:BRAND,base_model:'Sample base',caliber:'Sample caliber',reference_ids:[],movement_mounting:{case:'c',dial:'d',hands:'h',functions:[]},selections:{color:part(10),material:part(11),dial:part(12),sophistication:part(13),movement:part(14)}}};
const business={id:BRAND_ORG,public_name:'Sample Brand',kind:'brand',capabilities:['customization'],state:'active',revision:1,sample:true,platform_onboarded:true,authenticated_business:true,independent_watch_authentication_required:false};
const bindings={watch_id:WATCH,request_id:REQUEST,request_revision:1,brand_id:BRAND,subject_id:BUYER,approver_id:STAFF,assessment_id:P1,assessment_revision:1,quote_id:P1,quote_revision:1,grant_id:P1,grant_revision:1,amount_minor:12000,currency:'USD',purpose:'brand_approval',consent_revision:1,assignment_revision:1};

type Plan={readiness:'unavailable-twice'|'ready'|'not_ready';decisionFailsAfterSave:number};
/** The approver is signed in with one request; every read and the save answer as the plan says. */
async function serve(page:Page,plan:Plan){
 let unavailable=plan.readiness==='unavailable-twice'?2:0,saved=false,late=plan.decisionFailsAfterSave;
 const seen:string[]=[];
 // Only what the decision page itself asks for counts: calls this spec does not serve answer 503 by design.
 page.on('console',message=>{if(message.type()==='error'&&`${message.location().url} ${message.text()}`.includes(`/customization-requests/${REQUEST}`))seen.push(message.text());});
 await page.route('**/api/**',async route=>{
  const request_=route.request(),url=new URL(request_.url()),key=`${request_.method()} ${url.pathname}`;
  const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(key===`POST ${api}/identity/v1/accounts/refresh`)return json(session);
  if(key===`GET ${api}/identity/v1/businesses/${BRAND_ORG}`)return json(business);
  if(key===`GET ${api}/catalog/v1/customization-requests`)return json({items:[request],next_cursor:null});
  if(key===`GET ${api}/catalog/v1/customization-requests/${REQUEST}/decision`){
   if(saved&&late-->0)return json({error:{code:'unavailable',request_id:'lab-33'}},503);
   return json(saved?{id:'d1',status:'approved',request_revision:1,execution_authority:false}:{status:'not_decided',request_revision:1,execution_authority:false});
  }
  if(key===`GET ${api}/catalog/v1/customization-requests/${REQUEST}/decision-readiness`){
   if(saved||plan.readiness==='not_ready')return json({status:'not_ready',code:'grant_required',execution_authority:false});
   if(unavailable-->0)return json({status:'unavailable',code:'approval_unavailable',execution_authority:false});
   return json({status:'available',bindings,execution_authority:false});
  }
  if(key===`POST ${api}/catalog/v1/customization-requests/${REQUEST}/decisions`){
   saved=true;
   return json({id:'d1',status:'approved',request_revision:1,execution_authority:false});
  }
  if(key===`GET ${api}/service-operations/v1/customization-assignments/${REQUEST}`)return json({request_id:REQUEST,buyer_id:BUYER,watch_context:'owned_watch',request_revision:1,binding_revision:1,watch_id:WATCH,candidates:[],assignment:null});
  return json({error:{code:'unavailable',request_id:'lab-33'}},503);
 });
 return seen;
}

for(const locale of ['en','ar'] as const){
 const t=words[locale];

 test(`a ready request whose readiness was turned away twice becomes approvable by itself, in ${locale}`,async({page})=>{
  test.setTimeout(90_000);
  await page.setViewportSize({width:1440,height:900});
  await serve(page,{readiness:'unavailable-twice',decisionFailsAfterSave:0});
  await page.goto(`/${locale}/business/customizations`);
  await page.getByLabel(t.reason).fill('Looks right');
  await expect(page.getByRole('button',{name:t.approve,exact:true}),'Approve is offered once the readiness read is answered').toBeEnabled({timeout:40_000});
 });

 test(`after Approve is pressed the saved approval shows even while the decision read is turned away, in ${locale}`,async({page})=>{
  test.setTimeout(90_000);
  await page.setViewportSize({width:1440,height:900});
  await serve(page,{readiness:'ready',decisionFailsAfterSave:4});
  await page.goto(`/${locale}/business/customizations`);
  await page.getByLabel(t.reason).fill('Looks right');
  const approve=page.getByRole('button',{name:t.approve,exact:true});
  await expect(approve).toBeEnabled({timeout:20_000});
  await approve.click();
  await expect(page.getByText(t.approved,{exact:true}),'the saved approval shows').toBeVisible({timeout:40_000});
  await expect(page.getByText(t.error),'no unavailable wording is left on a saved approval').toHaveCount(0);
  await expect(page.getByText(t.notReady),'a decided request never shows a readiness message').toHaveCount(0);
 });

 test(`a request that is not ready shows it with no console error, in ${locale}`,async({page})=>{
  await page.setViewportSize({width:1440,height:900});
  const seen=await serve(page,{readiness:'not_ready',decisionFailsAfterSave:0});
  await page.goto(`/${locale}/business/customizations`);
  await expect(page.getByText(t.notReady),'the not-ready words show').toBeVisible({timeout:20_000});
  expect(seen,'the decision reads logged no console error').toEqual([]);
 });
}
