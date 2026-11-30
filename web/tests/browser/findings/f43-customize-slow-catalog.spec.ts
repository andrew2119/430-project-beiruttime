import {expect,test} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * A brand catalog answer that outlasts the page's read deadline is asked for
 * again. The page keeps loading and then shows the options; it never reports the
 * catalog as unavailable for one slow answer.
 */

const api='/api/web/v1';
const BRAND_ORG='2b1a0f9e-8d7c-4b6a-9f5e-4d3c2b1a0f9e';
const brand={organization_id:BRAND_ORG,name:{en:'Sample Brand',ar:'علامة تجريبية'},kind:'brand',status:'active',offerings:['material'],sample:true};
const steel={id:'00000000-0000-4000-8000-000000000011',revision:1,kind:'material',component:'case',label:{en:'Sample steel',ar:'فولاذ تجريبي'},base_models:['Base-1'],calibers:['CAL-1'],available:true,details:{material:{en:'Steel',ar:'فولاذ'},grade:'316L',construction:'solid',substrate:null,thickness_micrometers:null}};
/** Longer than the client's four second read deadline. */
const SLOW_MS=5_000;

for(const {locale,theme} of PREFERENCES){
 test(`a slow catalog answer is asked again in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  // Notes an alert shown at any moment, including one a later answer takes away again.
  await page.addInitScript(()=>{
   new MutationObserver(()=>{if(document.querySelector('main [role="alert"]'))Reflect.set(window,'alertShown',true);}).observe(document,{childList:true,subtree:true});
  });
  let catalogReads=0;
  await page.route('**/api/**',async route=>{
   const request=route.request(),key=`${request.method()} ${new URL(request.url()).pathname}`;
   let answer:{status:number;body:unknown}={status:503,body:{error:{code:'unavailable',request_id:'support-test'}}};
   if(key===`POST ${api}/identity/v1/accounts/refresh`)answer={status:401,body:{error:{code:'unauthorized',request_id:'support-test'}}};
   else if(key===`GET ${api}/catalog/v1/brand-options/brands`)answer={status:200,body:{items:[brand],next_after:null}};
   else if(key===`GET ${api}/catalog/v1/brand-options/brands/${BRAND_ORG}`){
    answer={status:200,body:{brand,items:[steel]}};
    catalogReads+=1;
    if(catalogReads===1)await new Promise(resolve=>setTimeout(resolve,SLOW_MS));
   }
   // The page has already given up on the held request, so answering it may fail.
   await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)}).catch(()=>{});
  });
  await page.goto(`/${locale}/customize`);
  await expect(page.locator('main').getByText(steel.label[locale],{exact:true}).first()).toBeVisible({timeout:20_000});
  expect(await page.evaluate(()=>Reflect.get(window,'alertShown')===true),'no alert while the read is asked again').toBe(false);
  expect(catalogReads,'the slow read is asked again').toBe(2);
 });
}
