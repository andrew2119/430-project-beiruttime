import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import {shot} from '../visual/shot';
import {phoneShot} from '../helpers/phone-shot';
import en from '../../../features/pricing/quote-en.json';
import ar from '../../../features/pricing/quote-ar.json';
import workEn from '../../../features/authorized-work/en.json';
import workAr from '../../../features/authorized-work/ar.json';
import inboxEn from '../../../features/inbox/en.json';
import inboxAr from '../../../features/inbox/ar.json';
import opsEn from '../../../features/moderation/en.json';

/*
 * The care job pages with records on them: the shop's requests and jobs, the
 * customer's own jobs, an agreed repair price that opens its job, and the
 * business notices in the inbox. Every record here is sample data.
 */

const NOW=new Date('2026-11-28T10:00:00Z');
const api='/api/web/v1';
const PERSON='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const SHOP='8192a3b4-c5d6-4e7f-8091-a2b3c4d5e6f7';
const JOB='a3b4c5d6-e7f8-4091-a2b3-c4d5e6f70819';
const CASE='b4c5d6e7-f809-41a2-b3c4-d5e6f708192a';
const OTHER='c5d6e7f8-091a-42b3-84d5-e6f708192a3b';
const GRANTS=['business.jobs.write','business.records.read'];
const session=(shop:boolean,grants=GRANTS)=>({access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:PERSON,email:'person@example.test',display_name:'Test Person'},
 principal:{actor:{subject_id:PERSON,session_id:'session-1',organization_id:null},roles:shop?['dealer']:['buyer'],permissions:[],organizations:shop?[SHOP]:[],
 organization_grants:shop?[{organization_id:SHOP,roles:['dealer'],permissions:grants}]:[]},access_fingerprint:'fingerprint-1'});
const amounts={parts_minor:4000,labor_minor:14000,assessment_fee_minor:0,platform_fee_minor:900,seller_commission_minor:0,seller_net_minor:17100,payable_minor:18000};
const quote={id:'d6e7f809-1a2b-43c4-95e6-f708192a3b4c',revision:1,kind:'repair',source_id:CASE,source_revision:1,assessment_id:OTHER,assessment_revision:1,buyer_id:PERSON,organization_id:SHOP,author_id:PERSON,
 diagnosis:'The seals are worn and the movement needs a service.',currency:'USD',
 lines:[{id:'line-1',label:'Movement service',kind:'labor',mandatory:true,amount_minor:14000,part_reference:null},{id:'line-2',label:'New crown seal',kind:'part',mandatory:true,amount_minor:4000,part_reference:null}],
 assessment_fee_minor:0,return_fee_minor:0,warranty_terms:'Twelve months on the work done.',modification_terms:'Any extra work needs a new price.',indicative_min_minor:15000,indicative_max_minor:22000,
 indicative_basis:'Checked at the counter.',lead_time_days:14,expires_at:'2026-11-30T18:00:00Z',economics_expires_at:null,terms_digest:'a'.repeat(64),
 policy:{sample:true,schedule_id:'usd-job-v2',revision:2,buyer_fee_bps:0,business_fee_bps:500,seller_commission_bps:0,rounding:'half_up',minor_unit_exponent:2},full_total:amounts,state:'accepted',
 decision:{state:'accepted',selected_line_ids:['line-1','line-2'],accepted_fee_lines:{assessment:false,return_transport:false},amounts}};

const answers:Record<string,unknown>={
 [`GET ${api}/identity/v2/businesses/mine`]:{items:[{id:SHOP,name:'Sample Watches',kind:'dealer',role:'owner',capabilities:[]}],total:1},
 [`GET ${api}/identity/v1/businesses/${SHOP}`]:{id:SHOP,public_name:'Sample Watches'},
 [`GET ${api}/service-operations/v1/directory/maintenance/${SHOP}/choices`]:{items:[{id:CASE,purpose:'servicing',revision:1,chosen_at:'2026-11-27T09:15:00Z'}],next_after:null},
 [`GET ${api}/service-operations/v1/service-cases`]:{items:[{case_id:CASE,case_revision:1,assessment_id:OTHER,revision:1,diagnosis:'The seals are worn and the movement needs a service.',
  lines:[{id:'line-1',label:'Movement service',kind:'labor',mandatory:true},{id:'line-2',label:'New crown seal',kind:'part',mandatory:true}],current:true}]},
 [`GET ${api}/service-operations/v1/authorized-work/jobs`]:{items:[{id:JOB,watch_id:OTHER,order_kind:'service_job',payment_state:'paid_held',custody:true,held:false,created_at:'2026-11-26T08:30:00Z'},
  {id:CASE,watch_id:OTHER,order_kind:'service_job',payment_state:'unpaid',custody:false,held:false,created_at:'2026-11-25T12:00:00Z'}],next_cursor:null},
 [`GET ${api}/service-operations/v1/authorized-work/subjects/${JOB}`]:{subject_id:JOB,watch_id:OTHER,actor_id:PERSON,organization_id:SHOP,expected_revision:1,source_revision:1,quote_id:quote.id,quote_revision:1,
  policy_revision:2,responsible_actor_id:PERSON,server_now:NOW.toISOString(),accepted_lines:[{id:'line-1',label:'line-1'},{id:'line-2',label:'line-2'}]},
 [`GET ${api}/service-operations/v1/authorized-work/subjects/${JOB}/observations`]:{items:[{operation_id:'step-1',kind:'progress',note:'Movement cleaned and oiled.',observed_at:'2026-11-27T11:00:00Z',next_action:'Fit the new crown seal.'}],total:1,next_offset:null,complete:true,release_eligible:false},
 [`GET ${api}/service-operations/v1/authorized-work/subjects/${JOB}/quality`]:{subject_id:JOB,status:'reopened',blocked:null,revision:1,
  return_parts:[{reference:'crown-seal',quantity:1,disposition:'removed_return'}],checks:[{checked_at:'2026-11-27T15:30:00Z',by_you:false,passed:false,
  tests:[{name:'Water resistance, 3 bar',passed:false,result:'Pressure fell during the test.'}],condition:{passed:true,note:'Case and dial unmarked.'},
  fit:{passed:true,note:'Crown and bracelet sit flush.'},returned_parts:{passed:true,note:'Old crown seal bagged for the customer.'}}]},
 [`GET ${api}/orders/v1/orders`]:{items:[{id:JOB,order_kind:'service_job',state:'paid_held',total_minor:18000}]},
 [`GET ${api}/orders/v1/orders/${JOB}`]:{order:{id:JOB,order_kind:'service_job',state:'paid_held',total_minor:18000},history:[{action:'allocate-job',occurred_at:'2026-11-26T08:30:00Z'},{action:'payment-confirmed',occurred_at:'2026-11-26T09:00:00Z'},{action:'pre-release-intake',occurred_at:'2026-11-26T14:00:00Z'}]},
 [`GET ${api}/service-operations/v1/authorized-work/mine/${JOB}`]:{subject_id:JOB,paused:false,items:[{kind:'progress',noted_at:'2026-11-27T11:00:00Z'}]},
 [`GET ${api}/pricing/v1/repair-quotes`]:{items:[quote],unavailable:[],total:1,page:1,page_size:20},
 [`POST ${api}/orders/v1/work-authority/jobs/from-quote`]:{order_id:JOB},
 [`GET ${api}/communications/v1/inbox`]:{items:[],unread_count:0,total_count:0,next_cursor:null},
 [`GET ${api}/communications/v1/inbox/preferences`]:{optional_enabled:true,revision:1},
 [`GET ${api}/communications/v1/inbox/businesses/${SHOP}`]:{organization_id:SHOP,items:[{id:OTHER,organization_id:SHOP,kind:'business_chosen',resource_id:CASE,resource_revision:1,event_time:'2026-11-27T09:15:00Z',read_at:null,cleared_at:null,revision:1}],unread_count:1,total_count:1,next_cursor:null},
};

/** Signs the person in and answers the page's own reads; anything else is an outage. */
async function serve(page:Page,shop:boolean,grants=GRANTS){
 await page.clock.setFixedTime(NOW);
 await page.route('**/api/**',async route=>{
  const request=route.request(),url=new URL(request.url()),key=`${request.method()} ${url.pathname}`;
  // A business sees no prices of its own here; the customer sees the one they agreed.
  const body=key===`POST ${api}/identity/v1/accounts/refresh`?session(shop,grants)
   :key===`GET ${api}/pricing/v1/repair-quotes`&&url.searchParams.has('organization_id')?{items:[],unavailable:[],total:0,page:1,page_size:20}:answers[key];
  await route.fulfill({status:body?200:503,contentType:'application/json',body:JSON.stringify(body??{error:{code:'unavailable',request_id:'finding-test'}})});
 });
}
/** The records each page must show, in the reader's own language. */
async function records(page:Page,id:'shop-desk'|'quality'|'my-jobs'|'progress'|'inbox',locale:string){
 const work=locale==='ar'?workAr:workEn,main=page.locator('main');
 if(id==='shop-desk'){
  const jobs=main.locator('li.bt-work-job');
  await expect(jobs).toHaveCount(2);
  await expect(jobs.nth(0).getByText(work.work_authorized,{exact:true})).toBeVisible();
  await expect(jobs.nth(1).getByText(work.work_awaiting_custody,{exact:true})).toBeVisible();
  await expect(main.getByText('Movement cleaned and oiled.',{exact:true})).toBeVisible();
  await expect(main.getByRole('heading',{name:work.qualityTitle,exact:true})).toBeVisible();
  await expect(main.getByText(work.qualityAbout,{exact:true})).toBeVisible();
  await expect(main.getByText('Pressure fell during the test.')).toBeVisible();
 }else if(id==='quality'){
  await expect(main.locator('li.bt-work-job')).toHaveCount(2);
  await expect(main.getByRole('heading',{name:work.qualityTitle,exact:true})).toBeVisible();
  await expect(main.getByText(work.qualityAbout,{exact:true})).toBeVisible();
  await expect(main.getByRole('button',{name:work.qualitySave,exact:true})).toBeVisible();
  await expect(main.getByText('Pressure fell during the test.')).toBeVisible();
 }else if(id==='my-jobs'||id==='progress'){
  const steps=main.locator('ol.bt-work-steps');
  for(const word of [work.stepAgreed,work.stepPaid,work.stepReceived,work.shopProgress])
   await expect(steps.getByText(word,{exact:true})).toBeVisible();
  await expect(main.getByText(work.nextWork,{exact:true})).toBeVisible();
 }else{
  await expect(main.getByRole('heading',{name:(locale==='ar'?inboxAr:inboxEn).business_chosen,exact:true})).toBeVisible();
 }
}
const fits=(page:Page)=>page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1);

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en,name=(page:string)=>`care-${page}-${locale}-${theme}`;

 for(const [id,path,shop] of [
  ['shop-desk',`/business/work?organization_id=${SHOP}&job=${JOB}`,true],
  ['quality',`/business/quality?organization_id=${SHOP}&job=${JOB}`,true],
  ['my-jobs','/care/jobs',false],
  ['progress','/care/progress',false],
  ['inbox','/inbox',true],
 ] as const){
  test(`${id} shows its records in ${locale} ${theme}`,async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   await serve(page,shop);
   await page.goto(`/${locale}${path}`);
   const main=page.locator('main');
   await expect(main.getByRole('heading',{level:2}).first()).toBeVisible();
   await expect(main.locator('time').first()).toBeVisible();
   await expect(main.locator('.bt-state[data-kind="error"]')).toHaveCount(0);
   await records(page,id,locale);
   expect(await fits(page),'nothing runs off the side').toBe(true);
   await shot(page,name(id),{fullPage:true});
   await phoneShot(page,name(id));
  });
 }

 test(`an agreed repair price leads to its job in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,false);
  await page.goto(`/${locale}/repair-quotes`);
  const desk=page.locator('.l14-desk');
  await expect(desk.getByText(t.jobOpen,{exact:true})).toBeVisible();
  await expect(desk.getByRole('link',{name:t.seeJobs})).toHaveAttribute('href',`/${locale}/care/jobs`);
  expect(await fits(page),'nothing runs off the side').toBe(true);
  await shot(page,name('agreed-price'),{fullPage:true});
  await phoneShot(page,name('agreed-price'));
 });

 test(`diagnostic only: a shop on repair quotes with its name read late in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,true);
  await page.route(`**${api}/identity/v1/businesses/${SHOP}`,async route=>{await new Promise(resolve=>setTimeout(resolve,1500));await route.fallback();});
  await page.goto(`/${locale}/repair-quotes?organization_id=${SHOP}`);
  const desk=page.locator('.l14-desk');
  await expect(desk.getByRole('link',{name:t.openJobs})).toBeVisible();
  const height=()=>page.evaluate(()=>document.documentElement.scrollHeight);
  const first=await height(),text=await desk.innerText();
  let error='';
  try{await shot(page,name('shop-prices-diag'),{fullPage:true});}catch(caught){error=String((caught as Error).message).split('\n')[0];}
  const last=await height();
  console.log(`[diag ${locale} ${theme}] height ${first} -> ${last}, text changed ${text!==await desk.innerText()}, ${error||'shot ok'}`);
  expect(error).toBe('');
 });

 test(`a shop on repair quotes is led to its requests in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,true);
  await page.goto(`/${locale}/repair-quotes?organization_id=${SHOP}`);
  await expect(page.locator('.l14-desk').getByRole('link',{name:t.openJobs})).toHaveAttribute('href',`/${locale}/business/work?organization_id=${SHOP}`);
  expect(await fits(page),'nothing runs off the side').toBe(true);
  await shot(page,name('shop-prices'),{fullPage:true});
  await phoneShot(page,name('shop-prices'));
 });
}

test('a diagnosis is never saved against a request the shop has not seen',async({page,context,baseURL})=>{
 await chooseTheme(context,baseURL!,PREFERENCES[0].theme);
 await serve(page,true);
 let revision=1;
 const sent:{case_revision:number}[]=[];
 await page.route(`**${api}/service-operations/v1/directory/maintenance/${SHOP}/choices`,route=>route.fulfill({json:{items:[{id:CASE,purpose:'servicing',revision,chosen_at:'2026-11-27T09:15:00Z'}],next_after:null}}));
 // The customer changes the request while the shop is writing, so the first save is refused.
 await page.route(`**${api}/service-operations/v1/service-cases/${CASE}/diagnosis*`,async route=>{
  sent.push(route.request().postDataJSON());
  const stale=sent.length===1;
  if(stale)revision=2;
  await route.fulfill(stale?{status:409,json:{error:{code:'source_changed',request_id:'finding-test'}}}:{json:{}});
 });
 await page.goto(`/en/business/work?organization_id=${SHOP}`);
 await page.getByRole('button',{name:workEn.changeDiagnosis,exact:true}).click();
 const save=page.getByRole('button',{name:workEn.saveDiagnosis,exact:true});
 await save.click();
 await expect(page.getByText(workEn.diagnosisRequestMoved,{exact:true})).toBeVisible();
 await expect(save).toBeDisabled();
 await page.getByRole('button',{name:workEn.diagnosisKeepWriting,exact:true}).click();
 await save.click();
 await expect.poll(()=>sent.map(body=>body.case_revision)).toEqual([1,2]);
});

test('a member who only works jobs can record an intake without opening saved records',async({page,context,baseURL})=>{
 await chooseTheme(context,baseURL!,PREFERENCES[0].theme);
 await serve(page,true,['business.jobs.write']);
 const sent:{organization:string|null;body:Record<string,unknown>}[]=[];
 await page.route(`**${api}/service-operations/v1/intake/records*`,route=>{
  const request=route.request();
  if(request.method()!=='POST')return route.fulfill({status:403,json:{error:{code:'access_denied',request_id:'finding-test'}}});
  sent.push({organization:new URL(request.url()).searchParams.get('organization_id'),body:request.postDataJSON()});
  return route.fulfill({json:{id:OTHER}});
 });
 await page.goto('/en/business-intake');
 await expect(page.getByText(opsEn.intakeRecordsHidden,{exact:true})).toBeVisible();
 await expect(page.getByRole('heading',{name:opsEn.newIntake,exact:true})).toBeVisible();
 await expect(page.getByText(opsEn.intakeNotSetUp,{exact:true})).toHaveCount(0);
 expect(await fits(page),'nothing runs off the side').toBe(true);
 await shot(page,'care-intake-jobs-only',{fullPage:true});
 await phoneShot(page,'care-intake-jobs-only');
 const form=page.locator('form.ops-form');
 await form.getByRole('combobox',{name:new RegExp(`^${opsEn.order_id}:`)}).click();
 await page.getByRole('option',{name:new RegExp(`^${opsEn.intakeServiceJob}`)}).first().click();
 for(const [label,value] of [[opsEn.serial,'SN-1001'],[opsEn.reference,'REF-77'],[opsEn.movement,'Automatic'],[opsEn.received_condition,'Light wear.'],[opsEn.reported_issue,'Stops overnight.']])
  await page.getByLabel(label,{exact:true}).fill(value);
 await page.getByRole('button',{name:opsEn.saveIntake,exact:true}).click();
 await expect(page.getByText(opsEn.saved,{exact:true}).first()).toBeVisible();
 expect(sent).toHaveLength(1);
 expect(sent[0].organization).toBe(SHOP);
 expect(sent[0].body.order_id).toBe(JOB);
});

const qualityPath=`${api}/service-operations/v1/authorized-work/subjects/${JOB}/quality`;
const standing=answers[`GET ${qualityPath}`] as {revision:number};

test('a check never covers work recorded after it was started',async({page,context,baseURL})=>{
 await chooseTheme(context,baseURL!,PREFERENCES[0].theme);
 await serve(page,true);
 let revision=1;
 const sent:{expected_revision:number}[]=[];
 // Someone records more work while the check is being written, so the first send is refused.
 await page.route(`**${qualityPath}*`,async route=>{
  if(route.request().method()!=='POST')return route.fulfill({json:{...standing,revision}});
  sent.push(route.request().postDataJSON());
  const stale=sent.length===1;
  if(stale)revision=2;
  await route.fulfill(stale?{status:409,json:{error:{code:'source_changed',request_id:'finding-test'}}}:{json:{...standing,revision}});
 });
 await page.goto(`/en/business/quality?organization_id=${SHOP}&job=${JOB}`);
 await page.getByLabel(workEn.qualityTestName,{exact:true}).fill('Water resistance, 3 bar');
 await page.getByLabel(workEn.qualityTestResult,{exact:true}).fill('Held');
 for(const note of [workEn.note_condition,workEn.note_fit,workEn.note_returned_parts])await page.getByLabel(note,{exact:true}).fill('Checked.');
 const verdicts=page.locator('main').getByRole('radio',{name:workEn.checkPassed,exact:true});
 await expect(verdicts).toHaveCount(4);
 for(let index=0;index<4;index++)await verdicts.nth(index).click();
 const save=page.getByRole('button',{name:workEn.qualitySave,exact:true});
 await save.click();
 await expect(page.getByText(workEn.qualityMoved,{exact:true})).toBeVisible();
 await expect(save).toBeDisabled();
 await page.getByRole('button',{name:workEn.qualityReviewed,exact:true}).click();
 // The recorded work is on the page, what was typed stays, and every outcome is chosen again.
 await expect(page.getByText('Movement cleaned and oiled.',{exact:true})).toBeVisible();
 await expect(page.getByLabel(workEn.qualityTestResult,{exact:true})).toHaveValue('Held');
 await expect(save).toBeDisabled();
 for(let index=0;index<4;index++)await verdicts.nth(index).click();
 await save.click();
 await expect.poll(()=>sent.map(body=>body.expected_revision)).toEqual([1,2]);
});
