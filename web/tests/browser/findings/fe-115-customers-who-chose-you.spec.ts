import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import en from '../../../features/pricing/quote-en.json';
import ar from '../../../features/pricing/quote-ar.json';

/*
 * A business owner who switches brand or repair quotes to their business sees
 * a section for the customers who chose them, and an empty one says where those
 * requests will appear instead of inviting the business to ask itself for a
 * quote. The personal view keeps its own empty state and one action.
 */

const NOW=new Date('2026-11-28T10:00:00Z');
const api='/api/web/v1';
const BUYER='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const session=(organizations:string[]=[],jobs=true)=>({access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations,organization_grants:jobs?organizations.map(organization_id=>({organization_id,roles:[],permissions:['business.jobs.write']})):[]},access_fingerprint:'fingerprint-1'});
type Answer={status?:number;body:unknown};
const unavailable:Answer={status:503,body:{error:{code:'unavailable',request_id:'finding-test'}}};
/** Signs the buyer in (or leaves a guest signed out) and answers the page's own requests; anything else is an outage. */
async function serve(page:Page,signedIn:boolean|string[],answer:(key:string,address:URL,body:unknown)=>Answer|undefined,jobs=true){
 const seen:{key:string;address:URL;body:unknown}[]=[];
 await page.clock.setFixedTime(NOW);
 await page.route('**/api/**',async route=>{
  const request=route.request(),address=new URL(request.url()),key=`${request.method()} ${address.pathname}`;
  const body=request.postData()?JSON.parse(request.postData()!):undefined;
  seen.push({key,address,body});
  const reply=key===`POST ${api}/identity/v1/accounts/refresh`?signedIn?{body:session(Array.isArray(signedIn)?signedIn:[],jobs)}:{status:401,body:{error:{code:'unauthenticated',request_id:'finding-test'}}}
   :signedIn?answer(key,address,body)??unavailable:unavailable;
  await route.fulfill({status:reply.status??200,contentType:'application/json',body:JSON.stringify(reply.body)});
 });
 return seen;
}
const ORG='8192a3b4-c5d6-4e7f-8091-a2b3c4d5e6f7';
const empty={items:[],unavailable:[],total:0,page:1,page_size:10};
const answers=(key:string)=>key===`GET ${api}/pricing/v1/brand-quotes`||key===`GET ${api}/pricing/v1/repair-quotes`?{body:empty}:undefined;
/* The accepted sentence, with the business named the way the scope choice names it. */
const CHOSEN={
 en:{own:'When a customer chooses your business for servicing, the request appears here.',second:'When a customer chooses Business 2 for servicing, the request appears here.'},
 ar:{own:'عندما يختار عميل عملك للصيانة، يظهر الطلب هنا.',second:'عندما يختار عميل عمل رسمي 2 للصيانة، يظهر الطلب هنا.'},
};
/* Repair quotes lists a business's servicing requests in Care jobs, so its section leads there. */
const JOBS={
 en:(business:string)=>en.chosenJobs.replace('{business}',business),
 ar:(business:string)=>ar.chosenJobs.replace('{business}',business),
};
const SECOND='92a3b4c5-d6e7-4f80-9102-b3c4d5e6f708';
const amounts={parts_minor:20000,labor_minor:0,assessment_fee_minor:0,platform_fee_minor:1000,seller_commission_minor:1000,seller_net_minor:19000,payable_minor:20000};
/** A quote the second business has already issued to one customer. */
const issued=(kind:'brand'|'repair')=>({id:'a3b4c5d6-e7f8-4091-a2b3-c4d5e6f70819',revision:1,kind,source_id:'b4c5d6e7-f809-41a2-b3c4-d5e6f708192a',source_revision:1,assessment_id:'c5d6e7f8-091a-42b3-84d5-e6f708192a3b',assessment_revision:1,buyer_id:'d6e7f809-1a2b-43c4-95e6-f708192a3b4c',organization_id:SECOND,author_id:BUYER,diagnosis:'Crystal replacement',currency:'USD',lines:[{id:'line-1',label:'Crystal',kind:'part',mandatory:true,amount_minor:20000,part_reference:null}],assessment_fee_minor:0,return_fee_minor:0,warranty_terms:'Twelve months',modification_terms:'No modifications',indicative_min_minor:20000,indicative_max_minor:25000,indicative_basis:'Visible damage',lead_time_days:14,expires_at:'2026-11-30T18:00:00Z',economics_expires_at:null,terms_digest:'a'.repeat(64),policy:{sample:true,schedule_id:'usd-job-v2',revision:2,buyer_fee_bps:0,business_fee_bps:500,seller_commission_bps:500,rounding:'half_up',minor_unit_exponent:2},full_total:amounts,state:'issued',decision:null});

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en,sentence=CHOSEN[locale==='ar'?'ar':'en'];
 for(const [route,personalAction] of [['brand-quotes',t.emptyBrandAction],['repair-quotes',t.emptyRepairAction]] as const){
  test(`a business sees the customers who chose it on ${route} in ${locale} ${theme}`,async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   const seen=await serve(page,[ORG],answers);
   await page.goto(`/${locale}/${route}`);
   const desk=page.locator('.l14-desk');
   await expect(desk.getByRole('heading',{name:t.empty})).toBeVisible();
   await expect(desk.getByRole('link',{name:personalAction})).toBeVisible();
   await expect(desk.getByRole('radio',{name:t.personal})).toBeChecked();

   await desk.getByRole('radio',{name:t.business}).check();
   const chosen=desk.locator('.bt-state').filter({has:page.getByRole('heading',{name:t.chosenTitle})});
   await expect(chosen).toBeVisible();
   if(route==='repair-quotes'){
    await expect(chosen.getByText(JOBS[locale==='ar'?'ar':'en'](locale==='ar'?'عملك':'your business'),{exact:true})).toBeVisible();
    await expect(chosen.locator('a,button'),'the one action opens the requests').toHaveCount(1);
    await expect(chosen.getByRole('link',{name:t.openJobs})).toHaveAttribute('href',`/${locale}/business/work?organization_id=${ORG}`);
   }else{
    await expect(chosen.getByText(sentence.own,{exact:true})).toBeVisible();
    await expect(chosen.locator('a,button'),'a business is not invited to ask itself for a quote').toHaveCount(0);
   }
   await expect(desk.getByRole('link',{name:personalAction})).toHaveCount(0);
   await expect(desk.getByRole('button',{name:t.refresh}),'nothing listed, nothing to refresh').toHaveCount(0);
   await expect(page).toHaveURL(new RegExp(`organization_id=${ORG}`));
   expect(seen.some(read=>read.key===`GET ${api}/pricing/v1/${route}`&&read.address.searchParams.get('organization_id')===ORG),'the business list is read for the business').toBe(true);
  });

  test(`a business link opens straight on the customers who chose it on ${route} in ${locale} ${theme}`,async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   await serve(page,[ORG],answers);
   await page.goto(`/${locale}/${route}?organization_id=${ORG}`);
   await expect(page.locator('.l14-desk').getByRole('heading',{name:t.chosenTitle})).toBeVisible();
   await expect(page.locator('.l14-desk').getByRole('radio',{name:t.business})).toBeChecked();
  });
 }

 test(`a member who does not work on jobs is told who answers servicing requests in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,[ORG],answers,false);
  await page.goto(`/${locale}/repair-quotes?organization_id=${ORG}`);
  const chosen=page.locator('.l14-desk .bt-state').filter({has:page.getByRole('heading',{name:t.chosenTitle})});
  await expect(chosen.getByText(t.chosenReadOnly.replace('{business}',locale==='ar'?'عملك':'your business'),{exact:true})).toBeVisible();
  await expect(chosen.locator('a,button')).toHaveCount(0);
 });

 for(const route of ['brand-quotes','repair-quotes'] as const){
  test(`each of two businesses is named beside its own quotes on ${route} in ${locale} ${theme}`,async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   const kind=route==='brand-quotes'?'brand' as const:'repair' as const;
   await serve(page,[ORG,SECOND],(key,address)=>key===`GET ${api}/pricing/v1/${route}`&&address.searchParams.get('organization_id')===SECOND
    ?{body:{items:[issued(kind)],unavailable:[],total:1,page:1,page_size:kind==='brand'?10:20}}:answers(key));
   await page.goto(`/${locale}/${route}`);
   const desk=page.locator('.l14-desk');
   await desk.getByRole('radio',{name:`${t.business} 2`}).check();
   const chosen=desk.locator('.bt-state').filter({has:page.getByRole('heading',{name:t.chosenTitle})});
   const named=route==='repair-quotes'?JOBS[locale==='ar'?'ar':'en'](locale==='ar'?'عمل رسمي 2':'Business 2'):sentence.second;
   await expect(chosen.getByText(named,{exact:true})).toBeVisible();
   await expect(desk.getByText('Crystal replacement',{exact:true})).toBeVisible();
   await expect(desk.getByRole('button',{name:t.refresh}),'records can be read again').toHaveCount(1);
  });
 }
}
