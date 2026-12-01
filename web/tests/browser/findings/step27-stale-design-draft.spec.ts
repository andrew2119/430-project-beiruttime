import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/*
 * Lab walk 046, step 27: the buyer attached their saved design to a draft, gave
 * consent on that draft, then saved the design again in Personalize. The draft
 * stayed on the older design, so "Review your choices" always answered "Saved
 * revision changed" and "Send the reviewed request" never enabled. Nothing on the
 * page could bring that draft up to date, and starting a new draft loses its
 * consent. The page now says why and lets the buyer take their current design
 * onto the same draft, then review and send it.
 */

const api='/api/web/v1',catalog=`${api}/catalog/v1`;
const BRAND='6c1e4d2f-3b5a-4c7d-9e8f-1a2b3c4d5e6f';
const BUYER='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const DRAFT='c01694a6-2b3c-4d4e-9f5a-6b7c8d9e0f1a';
const DESIGN='96c3c5a4-1a2b-4c3d-8e4f-5a6b7c8d9e0f';
const REQUEST='34b6e558-7a8b-4c9d-8e0f-1a2b3c4d5e6f';
const MOVEMENT='0f1e2d3c-4b5a-4968-8776-655443322110';
const OLD_COLOR='1a1a1a1a-1111-4111-8111-111111111111',NEW_COLOR='2b2b2b2b-2222-4222-8222-222222222222';
const choices={material:'3c3c3c3c-3333-4333-8333-333333333333',dial:'4d4d4d4d-4444-4444-8444-444444444444',sophistication:'5e5e5e5e-5555-4555-8555-555555555555'};
const NOTES='Engrave the caseback with a cedar.';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.com',display_name:'Sample Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};

const copy={
 en:{behind:'You saved this design again after attaching it, so this draft still holds the older version. Use your current design to review and send this request; your notes stay with this draft.',use:'Use my current design',unavailable:'Your saved design changed or cannot be shown. Open it again before attaching it; your saved notes stay private.',review:'Review your choices',send:'Send the reviewed request',stale:'Saved revision changed',valid:'Supported for review',done:'Submitted for assessment'},
 ar:{behind:'حفظت هذا التصميم مرة أخرى بعد إرفاقه، لذلك ما زالت هذه المسودة تحمل النسخة الأقدم. استخدم تصميمك الحالي لمراجعة هذا الطلب وإرساله؛ تبقى ملاحظاتك مع هذه المسودة.',use:'استخدم تصميمي الحالي',unavailable:'تغيّر تصميمك المحفوظ أو تعذّر عرضه. افتحه من جديد قبل إرفاقه؛ تبقى ملاحظاتك المحفوظة خاصة.',review:'مراجعة اختياراتك',send:'إرسال الطلب بعد مراجعته',stale:'تغيّرت النسخة المحفوظة',valid:'مدعوم للمراجعة',done:'تم الإرسال للمراجعة'},
};

function definition(en:string,ar:string){return{label:{en,ar}};}
function snapshot(color:string){
 const selection=(option_id:string,label:string)=>({option_id,option_revision:1,definition:definition(label,label)});
 return{brand_id:BRAND,base_model:'sample-base',caliber:'sample-caliber',reference_ids:[],movement_mounting:{},
  selections:{color:selection(color,'Cedar green'),material:selection(choices.material,'Steel'),dial:selection(choices.dial,'Sunburst'),sophistication:selection(choices.sophistication,'Plain'),movement:selection(MOVEMENT,'Sample automatic')}};
}

type State={revision:number;designRevision:number;color:string;submitted:boolean;patches:Record<string,unknown>[];validated:number[];submits:Record<string,unknown>[]};

function draft(state:State){
 return{id:DRAFT,revision:state.revision,updated_at:'2026-11-28T09:00:00Z',status:'draft',approved:false,payment_authority:false,submitted_request_id:state.submitted?REQUEST:null,
  configuration_id:DESIGN,configuration_revision:state.designRevision,brand_id:BRAND,kind:'customization',watch_context:'undecided',watch_reference:'',scope_intent:'',notes:NOTES,
  options:{color:state.color,...choices}};
}
/** The buyer's design as Personalize last saved it: revision 4, with a new case colour. */
const current={configuration_id:DESIGN,configuration_revision:4,brand_id:BRAND,base_model:'sample-base',caliber:'sample-caliber',options:{color:NEW_COLOR,...choices},
 selection_summary:[{kind:'color',component:'case',option_id:NEW_COLOR,option_revision:1,current:true}]};

/** Signs the buyer in with draft c01694a6, still holding revision 3 of a design now saved at revision 4. */
async function serve(page:Page,state:State){
 await page.route('**/api/**',async route=>{
  const request=route.request(),url=new URL(request.url()),path=url.pathname,method=request.method();
  const body=()=>request.postDataJSON() as Record<string,unknown>;
  const request_=()=>({id:REQUEST,revision:1,draft_id:DRAFT,buyer_id:BUYER,brand_id:BRAND,status:'submitted',configuration_digest:'digest-4',configuration:snapshot(NEW_COLOR),watch_context:'undecided',watch_reference:'',scope_intent:'',notes:NOTES,created_at:'2026-11-28T09:10:00Z'});
  let answer:{status:number;body:unknown};
  if(path===`${api}/identity/v1/accounts/refresh`)answer={status:200,body:session};
  else if(path===`${catalog}/request-drafts`)answer={status:200,body:{items:[draft(state)],total:1,next_cursor:null}};
  else if(path===`${catalog}/request-drafts/${DRAFT}`&&method==='PATCH'){
   const sent=body();state.patches.push(sent);
   state.revision+=1;state.designRevision=Number(sent.configuration_revision);state.color=String((sent.options as Record<string,string>).color);
   answer={status:200,body:{status:'succeeded',draft:draft(state)}};
  }
  else if(path===`${catalog}/request-drafts/${DRAFT}`)answer={status:200,body:draft(state)};
  else if(path===`${catalog}/request-drafts/${DRAFT}/readiness`)answer={status:200,body:{draft:draft(state),brand:{status:'available'},options:{status:'available',data:{items:[]}},intake:{status:'unavailable'},sections:{},
   configuration:state.designRevision===4?{status:'available',data:current}:{status:'unavailable',code:'stale_configuration'}}};
  else if(path===`${catalog}/request-draft-configurations/${DESIGN}`){
   // As Catalog answers: a pinned revision must still be current; with no revision it answers the current one.
   const pinned=url.searchParams.get('revision');
   answer=pinned===null||pinned==='4'?{status:200,body:current}:{status:409,body:{error:{code:'stale_configuration',request_id:'support-test'}}};
  }
  else if(path===`${catalog}/request-draft-catalogue`)answer={status:200,body:{status:'available',data:{items:[{id:BRAND,name:'Atelier Cedar'}],next_after:null}}};
  else if(path===`${catalog}/options/movement/selections/current`)answer={status:200,body:{selection:{id:'6f6f6f6f-6666-4666-8666-666666666666',revision:2,option_id:MOVEMENT}}};
  else if(path===`${catalog}/options/movement/${MOVEMENT}`)answer={status:200,body:{item:{label_en:'Sample automatic',label_ar:'حركة أوتوماتيكية تجريبية'}}};
  else if(path===`${catalog}/configurations/${DESIGN}/validate`){
   const revision=Number(body().configuration_revision);state.validated.push(revision);
   answer=revision===4?{status:200,body:{status:'valid',fields:{},digest:'digest-4',snapshot:snapshot(NEW_COLOR),physical_feasibility_pass:false,price_acceptance:false}}
    :{status:422,body:{error:{code:'configuration_incomplete',request_id:'support-test',details:{fields:{configuration:'stale_revision'}}}}};
  }
  else if(path===`${catalog}/request-drafts/${DRAFT}/submit`){
   state.submits.push(body());state.submitted=true;
   answer={status:200,body:{id:'7a7a7a7a-7777-4777-8777-777777777777',status:'succeeded',resource_id:REQUEST,request:request_()}};
  }
  else if(path===`${catalog}/customization-requests`)answer={status:200,body:{items:state.submitted?[request_()]:[]}};
  else if(path===`${catalog}/customization-requests/${REQUEST}/decision`)answer={status:200,body:{status:'pending',execution_authority:false}};
  else if(path===`${catalog}/customization-requests/${REQUEST}/revisions`)answer={status:200,body:{items:[],current_revision:1,total:0,next_cursor:null}};
  else answer={status:503,body:{error:{code:'unavailable',request_id:'support-test'}}};
  await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
 });
}

for(const {locale,theme} of PREFERENCES){
 const t=copy[locale];

 test(`step 27: a draft behind its saved design takes the current design and is sent, in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const state:State={revision:1,designRevision:3,color:OLD_COLOR,submitted:false,patches:[],validated:[],submits:[]};
  await serve(page,state);
  await page.goto(`/${locale}/custom-requests?draft=${DRAFT}`);
  const main=page.locator('main');

  // The walk's symptom: reviewing the draft as it stands answers that the saved revision changed.
  const review=main.getByRole('button',{name:t.review,exact:true}),send=main.getByRole('button',{name:t.send,exact:true});
  await review.click();
  await expect(main.getByRole('alert').filter({hasText:t.stale})).toBeVisible();
  await expect(send).toBeDisabled();

  // The page says why, in place of the generic "changed or cannot be shown" note, and offers the way on.
  await expect(main.getByText(t.behind,{exact:true})).toBeVisible();
  await expect(main.getByText(t.unavailable,{exact:true})).toHaveCount(0);
  await main.getByRole('button',{name:t.use,exact:true}).click();

  // The same draft takes revision 4 of the design and keeps the buyer's notes.
  await expect.poll(()=>state.patches.length).toBe(1);
  expect(state.patches[0]).toMatchObject({configuration_id:DESIGN,configuration_revision:4,brand_id:BRAND,notes:NOTES,expected_revision:1,options:{color:NEW_COLOR}});
  await expect(main.getByText(t.behind,{exact:true})).toHaveCount(0);
  expect(page.url()).toContain(`draft=${DRAFT}`);

  await review.click();
  await expect(main.getByText(t.valid,{exact:true})).toBeVisible();
  expect(state.validated).toEqual([3,4]);
  await send.click();
  await expect(main.getByText(t.done,{exact:true})).toBeVisible();
  expect(state.submits).toEqual([expect.objectContaining({draft_revision:2,configuration_id:DESIGN,configuration_revision:4,expected_digest:'digest-4'})]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'nothing runs off the side').toBe(true);
 });
}
