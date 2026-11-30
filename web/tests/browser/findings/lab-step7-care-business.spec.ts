import {expect,test,type Page} from '@playwright/test';
import workEn from '../../../features/authorized-work/en.json';
import workAr from '../../../features/authorized-work/ar.json';
import {requestReference} from '../../../features/authorized-work/reference';

/*
 * Demo Lab step 7, as a staff member of two shops: the second shop's job passed
 * its quality check, so its job and the customer request it came from read as
 * done, and the shop chosen on the care jobs page stays chosen on the quality
 * page and in the side menu. Every record here is sample data.
 */

const NOW=new Date('2026-12-01T10:00:00Z');
const api='/api/web/v1';
const PERSON='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const FIRST='8192a3b4-c5d6-4e7f-8091-a2b3c4d5e6f7';
const SECOND='9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const FIRST_JOB='a3b4c5d6-e7f8-4091-a2b3-c4d5e6f70819';
const DONE_JOB='1c301832-aaaa-4bbb-8ccc-dddddddddddd';
const CASE='e1d2c3b4-a596-4870-9a1b-2c3d4e5f6a7b';
const WATCH='c5d6e7f8-091a-42b3-84d5-e6f708192a3b';
const GRANTS=['business.jobs.write','business.records.read'];
const NAMES:Record<string,string>={[FIRST]:'First Sample Shop',[SECOND]:'Second Sample Shop'};
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:PERSON,email:'staff@example.test',display_name:'Sample Staff'},
 principal:{actor:{subject_id:PERSON,session_id:'session-1',organization_id:null},roles:['dealer'],permissions:[],organizations:[FIRST,SECOND],
  organization_grants:[FIRST,SECOND].map(organization_id=>({organization_id,roles:['dealer'],permissions:GRANTS}))},access_fingerprint:'fingerprint-1'};
const job=(id:string,extra:Record<string,unknown>={})=>({id,watch_id:WATCH,order_kind:'service_job',payment_state:'paid_held',custody:true,held:false,created_at:'2026-11-30T06:14:00Z',...extra});
const jobs:Record<string,unknown>={
 [FIRST]:{items:[job(FIRST_JOB)],next_cursor:null},
 // The second shop's job came from the customer's request and passed its quality check.
 [SECOND]:{items:[job(DONE_JOB,{request_id:CASE,quality_passed:true})],next_cursor:null},
};
const choices:Record<string,unknown>={
 [FIRST]:{items:[],next_after:null},
 [SECOND]:{items:[{id:CASE,purpose:'servicing',revision:1,chosen_at:'2026-11-30T06:07:00Z'}],next_after:null},
};

/** Signs the staff member in and answers the pages' own reads; anything else is an outage. */
async function serve(page:Page){
 await page.clock.setFixedTime(NOW);
 await page.route('**/api/**',async route=>{
  const request=route.request(),url=new URL(request.url()),path=url.pathname,key=`${request.method()} ${path}`;
  const organization=url.searchParams.get('organization_id')??'';
  const named=path.match(/\/identity\/v1\/businesses\/([^/]+)$/)?.[1];
  const chose=path.match(/\/directory\/maintenance\/([^/]+)\/choices$/)?.[1];
  const body=key===`POST ${api}/identity/v1/accounts/refresh`?session
   :named&&NAMES[named]?{id:named,public_name:NAMES[named]}
   :chose?choices[chose]
   :key===`GET ${api}/service-operations/v1/authorized-work/jobs`?jobs[organization]
   :key===`GET ${api}/service-operations/v1/service-cases`&&organization===SECOND?{items:[{case_id:CASE,case_revision:1,assessment_id:WATCH,revision:1,
     diagnosis:'Sample diagnosis: routine maintenance and a water seal check.',lines:[{id:'line-1',label:'Sample maintenance labor',kind:'labor',mandatory:true}],current:true}]}
   :undefined;
  await route.fulfill({status:body?200:503,contentType:'application/json',body:JSON.stringify(body??{error:{code:'unavailable',request_id:'finding-test'}})});
 });
}

for(const locale of ['en','ar'] as const){
 const work=locale==='ar'?workAr:workEn;

 test(`a job that passed its check and its request read as done in ${locale}`,async({page})=>{
  await serve(page);
  await page.goto(`/${locale}/business/work?organization_id=${SECOND}`);
  const main=page.locator('main'),jobRows=main.locator('li.bt-work-job');
  // The words this fix adds, read loosely so the spec also runs against the page before it.
  const added=(key:string)=>{const value=(work as Record<string,unknown>)[key];return typeof value==='string'?value:key;};
  await expect(jobRows).toHaveCount(1);
  await expect(main.getByText(work.work_authorized,{exact:true})).toHaveCount(0);
  await expect(jobRows.getByText(added('work_passed'),{exact:true})).toBeVisible();
  // The request became that job, so the shop is no longer asked to price it.
  const card=main.locator(`section[aria-label="${work.requests}"] li`);
  await expect(main.getByRole('link',{name:work.sendPrice})).toHaveCount(0);
  await expect(main.getByText(work.diagnosisSaved,{exact:true})).toHaveCount(0);
  await expect(card.getByText(added('requestBecameJob'),{exact:true})).toBeVisible();
 });

 test(`the shop chosen on the care jobs page stays chosen on the quality page in ${locale}`,async({page})=>{
  await serve(page);
  await page.goto(`/${locale}/business/work`);
  const main=page.locator('main'),heading=page.locator('nav.bt-shell-navigation [data-group="business"] h2');
  await expect(main.locator('#work-business')).toContainText(NAMES[FIRST]);
  await expect(heading).toHaveText(NAMES[FIRST]);
  await main.locator('#work-business').click();
  await page.getByRole('option',{name:NAMES[SECOND]}).click();
  await expect(main.locator('#work-business')).toContainText(NAMES[SECOND]);
  await expect(main.getByText(requestReference(CASE)).first()).toBeVisible();
  // The side menu names the shop being worked for.
  await expect(heading).toHaveText(NAMES[SECOND]);
  // Opening Quality and fit from the side menu keeps that shop.
  await page.locator(`nav.bt-shell-navigation a[href="/${locale}/business/quality"]`).click();
  await expect(page).toHaveURL(new RegExp(`/${locale}/business/quality$`));
  await expect(main.locator('#quality-business')).toContainText(NAMES[SECOND]);
  await expect(main.locator('li.bt-work-job').getByText(requestReference(CASE))).toBeVisible();
  await expect(heading).toHaveText(NAMES[SECOND]);
 });
}
