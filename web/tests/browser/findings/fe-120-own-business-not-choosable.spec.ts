import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import en from '../../../features/service-directory/en.json';
import ar from '../../../features/service-directory/ar.json';

/*
 * A business could save itself as its own service choice. A member now reads that
 * the business is theirs and goes to its entry; everyone else still chooses it.
 */

const api='/api/web/v1',directory=`${api}/service-operations/v1/directory`;
const OWN='6c1e4d2f-3b5a-4c7d-9e8f-1a2b3c4d5e6f';
const OTHER='8d9e0f1a-2b3c-4d4e-9f5a-6b7c8d9e0f1a';
const PERSON='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const listed=(id:string,name:string)=>({organization_id:id,revision:1,display_name:name,kind:'dealer',sample:false,capabilities:['maintenance'],contact:'+961 1 000 000',visit_en:'By appointment',visit_ar:'بموعد مسبق',scope_en:'Servicing for mechanical watches',scope_ar:'صيانة الساعات الميكانيكية'});
const businesses=[listed(OWN,'Atelier Cedar'),listed(OTHER,'Harbour Watch Room')];
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:PERSON,email:'person@example.test',display_name:'Test Person'},principal:{actor:{subject_id:PERSON,session_id:'session-1',organization_id:null},roles:['buyer','dealer'],permissions:[],organizations:[],organization_grants:[{organization_id:OWN,roles:['dealer'],permissions:['business.jobs.write']}]},access_fingerprint:'fingerprint-1'};

/** Signs a member of the first business in; every unlisted request is an outage. */
async function serve(page:Page){
 await page.route('**/api/**',async route=>{
  const path=new URL(route.request().url()).pathname;
  const found=businesses.find(business=>path===`${directory}/businesses/${business.organization_id}`);
  const answer=path===`${api}/identity/v1/accounts/refresh`?{status:200,body:session}
   :path===`${directory}/businesses`?{status:200,body:{items:businesses,total:2,next_after:null}}
   :found?{status:200,body:found}
   :path===`${directory}/choices/current`?{status:200,body:{choice:null}}
   :path===`${directory}/maintenance/${OWN}`?{status:200,body:{profile:{...businesses[0],published:true}}}
   :path===`${api}/identity/v2/businesses/mine`?{status:200,body:{items:[{id:OWN,name:'Atelier Cedar',kind:'dealer',role:'owner',capabilities:['maintenance']}],total:1}}
   :path===`${api}/identity/v1/businesses/${OWN}`?{status:200,body:{public_name:'Atelier Cedar'}}
   :{status:503,body:{error:{code:'unavailable',request_id:'support-test'}}};
  await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
 });
}

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en;

 test(`a member edits the business instead of choosing it in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page);
  await page.goto(`/${locale}/services?business=${OWN}`);
  const detail=page.locator('.directory-detail');
  await expect(detail.getByText(t.ownBusiness,{exact:true})).toBeVisible();
  await expect(detail.getByRole('button',{name:t.choose,exact:true})).toHaveCount(0);
  await detail.getByRole('button',{name:t.editEntry,exact:true}).click();
  await expect(page.getByRole('heading',{level:2,name:t.maintain,exact:true})).toBeFocused();
 });

 test(`another business can still be chosen in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page);
  await page.goto(`/${locale}/services?business=${OTHER}`);
  const detail=page.locator('.directory-detail');
  await expect(detail.getByRole('button',{name:t.choose,exact:true})).toBeVisible();
  await expect(detail.getByText(t.ownBusiness,{exact:true})).toHaveCount(0);
 });
}
