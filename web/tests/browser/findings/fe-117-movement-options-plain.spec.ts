import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import en from '../../../features/movement-option/en.json';
import ar from '../../../features/movement-option/ar.json';

/*
 * A brand whose movement options could not be read was told its permission was
 * denied, under a repeated heading with two reload buttons, and its saved choice
 * was named by a raw reference.
 */

const api='/api/web/v1',directory=`${api}/service-operations/v1/directory`,movement=`${api}/catalog/v1/options/movement`;
const BRAND='6c1e4d2f-3b5a-4c7d-9e8f-1a2b3c4d5e6f';
const PERSON='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const OPTION='8d9e0f1a-2b3c-4d4e-9f5a-6b7c8d9e0f1a';
const GONE='1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const listed={organization_id:BRAND,revision:1,display_name:'Atelier Cedar',kind:'brand',sample:false,capabilities:['customization'],contact:'+961 1 000 000',visit_en:'By appointment',visit_ar:'بموعد مسبق',scope_en:'Brand customization',scope_ar:'تخصيص العلامة'};
const option={id:OPTION,brand_id:BRAND,revision:1,label_en:'Hand-wound movement',label_ar:'حركة يدوية التعبئة',caliber:'HW-01',cases:['case-a'],dials:['dial-a'],hands:['hands-a'],functions:[],quote_minor:15000,currency:'USD'};
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:PERSON,email:'person@example.test',display_name:'Test Person'},principal:{actor:{subject_id:PERSON,session_id:'session-1',organization_id:null},roles:['buyer','brand'],permissions:[],organizations:[],organization_grants:[{organization_id:BRAND,roles:['brand'],permissions:['business.stock.write']}]},access_fingerprint:'fingerprint-1'};
const missing={status:404,body:{error:{code:'not_found',request_id:'support-test'}}};
const choice=(id:string)=>({id:'selection-1',brand_id:BRAND,option_id:id,option_revision:1,revision:1,configuration:{case:'case-a',dial:'dial-a',hands:'hands-a',functions:[]},status:'manual_review',quote_impact:{minor:15000,currency:'USD'}});

/** Signs a brand member in with the saved choice and offering answer the test asks for. */
async function serve(page:Page,{saved,offering}:{saved:string|null;offering:{status:number;body:unknown}}){
 await page.route('**/api/**',async route=>{
  const path=new URL(route.request().url()).pathname;
  const answer=path===`${api}/identity/v1/accounts/refresh`?{status:200,body:session}
   :path===`${directory}/businesses`?{status:200,body:{items:[listed],total:1,next_after:null}}
   :path===`${directory}/businesses/${BRAND}`?{status:200,body:listed}
   :path===`${directory}/choices/current`?{status:200,body:{choice:null}}
   :path===movement?{status:200,body:{items:[option],total:1,next_after:null}}
   :path===`${movement}/selections/current`?{status:200,body:{selection:saved?choice(saved):null,archived:false,selection_revision:saved?1:0}}
   :path===`${movement}/maintenance/${BRAND}`?offering
   :path===`${movement}/${GONE}`?missing
   :{status:503,body:{error:{code:'unavailable',request_id:'support-test'}}};
  await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
 });
}
const address=(locale:string)=>`/${locale}/services?purpose=customization&business=${BRAND}`;

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en;

 test(`unreachable offerings give one heading, one message and one button in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,{saved:null,offering:missing});
  await page.goto(address(locale));
  const panel=page.locator('.movement-panel');
  await expect(panel.getByRole('alert')).toContainText(t.editUnavailable);
  await expect(panel.getByRole('heading',{name:t.title,exact:true})).toHaveCount(1);
  await expect(panel.getByRole('button',{name:t.retryEditing,exact:true})).toHaveCount(1);
  await expect(panel.getByRole('button',{name:t.retry,exact:true})).toHaveCount(0);
  await expect(panel.getByRole('button',{name:t.save,exact:true})).toBeVisible();
 });

 test(`the saved choice is named by its movement in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,{saved:OPTION,offering:{status:200,body:{items:[],next_after:null}}});
  await page.goto(address(locale));
  const saved=page.locator('.movement-snapshot');
  await expect(saved).toContainText(locale==='ar'?option.label_ar:option.label_en);
  await expect(saved).not.toContainText(OPTION);
 });

 test(`a withdrawn saved choice says it is no longer offered in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,{saved:GONE,offering:{status:200,body:{items:[],next_after:null}}});
  await page.goto(address(locale));
  const saved=page.locator('.movement-snapshot');
  await expect(saved.getByText(t.withdrawn,{exact:true})).toBeVisible();
  await expect(saved).not.toContainText(GONE);
 });
}
