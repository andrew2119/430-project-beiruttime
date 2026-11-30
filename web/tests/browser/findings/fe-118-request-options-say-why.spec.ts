import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import en from '../../../features/request-drafts/en.json';
import ar from '../../../features/request-drafts/ar.json';

/*
 * The private request page left its option menus disabled with no reason and
 * showed five rows reading "Unavailable". It now says why the menus are off and
 * lists who acts next, without claiming progress it has not checked.
 */

const api='/api/web/v1',catalog=`${api}/catalog/v1`;
const BRAND='6c1e4d2f-3b5a-4c7d-9e8f-1a2b3c4d5e6f';
const BUYER='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const DRAFT='8d9e0f1a-2b3c-4d4e-9f5a-6b7c8d9e0f1a';
const NAME='Atelier Cedar';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const draft={id:DRAFT,revision:1,updated_at:'2026-11-28T09:00:00Z',status:'draft',approved:false,payment_authority:false,submitted_request_id:null,configuration_id:null,configuration_revision:null,brand_id:BRAND,kind:'customization',watch_context:'undecided',watch_reference:'',scope_intent:'',notes:'',options:{}};

/** Signs the buyer in with one saved draft; the brand's options fail until the test lets them load. */
async function serve(page:Page,state:{loads:boolean}){
 await page.route('**/api/**',async route=>{
  const path=new URL(route.request().url()).pathname;
  const answer=path===`${api}/identity/v1/accounts/refresh`?{status:200,body:session}
   :path===`${catalog}/request-drafts`?{status:200,body:{items:[draft],total:1,next_cursor:null}}
   :path===`${catalog}/request-drafts/${DRAFT}`?{status:200,body:draft}
   :path===`${catalog}/request-drafts/${DRAFT}/readiness`?{status:200,body:{draft,brand:{status:'available'},options:state.loads?{status:'available',data:{items:[]}}:{status:'unavailable'},intake:{status:'unavailable'},sections:{}}}
   :path===`${catalog}/request-draft-catalogue`?{status:200,body:{status:'available',data:{items:[{id:BRAND,name:NAME}],next_after:null}}}
   :{status:503,body:{error:{code:'unavailable',request_id:'support-test'}}};
  await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
 });
}

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en;

 test(`a new request says to choose a brand and lists what happens next in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,{loads:false});
  await page.goto(`/${locale}/custom-requests`);
  const main=page.locator('main');
  await expect(main.getByText(t.optionsChooseBrand,{exact:true})).toBeVisible();
  await expect(main.getByRole('heading',{level:2,name:t.steps,exact:true})).toBeVisible();
  const steps=main.locator('ol.request-readiness > li');
  await expect(steps).toHaveCount(4);
  await expect(steps.nth(0)).toContainText(t.stepDraft);
  await expect(steps.nth(3)).toContainText(t.brandStart);
  await expect(main.getByText(locale==='ar'?'غير متاح':'Unavailable',{exact:true})).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'nothing runs off the side').toBe(true);
 });

 test(`options that fail say so, and the retry names the brand in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const state={loads:false};
  await serve(page,state);
  await page.goto(`/${locale}/custom-requests?draft=${DRAFT}`);
  const main=page.locator('main');
  await expect(main.getByRole('alert').filter({hasText:t.optionsFailed})).toBeVisible();
  await expect(main).not.toContainText(BRAND);
  state.loads=true;
  await main.getByRole('button',{name:t.optionsRetry,exact:true}).click();
  await expect(main.getByText(t.optionsNone.replace('{brand}',NAME),{exact:true})).toBeVisible();
  await expect(main.getByText(t.optionsFailed,{exact:true})).toHaveCount(0);
 });
}
