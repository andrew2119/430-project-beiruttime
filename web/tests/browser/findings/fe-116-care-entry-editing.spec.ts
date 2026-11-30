import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import en from '../../../features/service-directory/en.json';
import ar from '../../../features/service-directory/ar.json';

/*
 * Editing a care entry showed a raw reference in place of the business name,
 * answered an unreachable service with a sign-in message and introduced the form
 * in internal words.
 */

const api='/api/web/v1',directory=`${api}/service-operations/v1/directory`;
const BRAND='6c1e4d2f-3b5a-4c7d-9e8f-1a2b3c4d5e6f';
const PERSON='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const NAME='Atelier Cedar';
const listed={organization_id:BRAND,revision:1,display_name:NAME,kind:'brand',sample:false,capabilities:['maintenance'],contact:'+961 1 000 000',visit_en:'By appointment',visit_ar:'بموعد مسبق',scope_en:'Servicing for mechanical watches',scope_ar:'صيانة الساعات الميكانيكية'};
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:PERSON,email:'person@example.test',display_name:'Test Person'},principal:{actor:{subject_id:PERSON,session_id:'session-1',organization_id:null},roles:['brand'],permissions:[],organizations:[],organization_grants:[{organization_id:BRAND,roles:['brand'],permissions:['business.jobs.write']}]},access_fingerprint:'fingerprint-1'};

/** Signs a member of the business in; the entry itself answers as the test asks. */
async function serve(page:Page,entry:{status:number;body:unknown}){
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname;
  const answer=path===`${api}/identity/v1/accounts/refresh`?{status:200,body:session}
   :path===`${directory}/businesses`?{status:200,body:{items:[listed],total:1,next_after:null}}
   :path===`${directory}/businesses/${BRAND}`?{status:200,body:listed}
   :path===`${directory}/maintenance/${BRAND}`?entry
   :path===`${api}/identity/v2/businesses/mine`?{status:200,body:{items:[{id:BRAND,name:NAME,kind:'brand',role:'owner',capabilities:['maintenance']}],total:1}}
   :path===`${api}/identity/v1/businesses/${BRAND}`?{status:200,body:{public_name:NAME}}
   :{status:503,body:{error:{code:'unavailable',request_id:'support-test'}}};
  await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
 });
}

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en;

 test(`the entry form names the business and says what it is for in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,{status:200,body:{profile:{...listed,published:true}}});
  await page.goto(`/${locale}/services`);
  const entry=page.locator('.directory-maintenance');
  await expect(entry.getByRole('heading',{level:2,name:t.maintain,exact:true})).toBeVisible();
  await expect(entry.getByText(t.maintenanceNotice,{exact:true})).toBeVisible();
  await expect(entry).toContainText(NAME);
  await expect(entry).not.toContainText(BRAND);
  await expect(entry.getByRole('button',{name:t.saveProfile,exact:true})).toBeVisible();
 });

 test(`an entry that cannot be reached says editing is unavailable in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,{status:404,body:{error:{code:'not_found',request_id:'support-test'}}});
  await page.goto(`/${locale}/services`);
  const entry=page.locator('.directory-maintenance');
  await expect(entry.getByRole('alert')).toContainText(t.editUnavailable);
  await expect(entry.getByRole('button',{name:t.retry,exact:true})).toHaveCount(1);
  await expect(entry.getByRole('button',{name:t.saveProfile,exact:true})).toHaveCount(0);
  await expect(entry).not.toContainText(BRAND);
 });
}
