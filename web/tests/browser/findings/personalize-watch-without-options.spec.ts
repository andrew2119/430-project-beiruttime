import {expect,test} from '@playwright/test';
import ar from '../../../features/brand-options/ar.json';
import en from '../../../features/brand-options/en.json';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * Where no brand offers options yet, Personalize showed an empty form and no watch at all.
 * The watch now shows as a preview on its own, with the note that it is an illustration.
 * The note naming a brand that has not published its options broke into three lines in Arabic;
 * it now reads as one sentence.
 */

const api='/api/web/v1';
const BRAND='7c1e2d3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
const official={id:BRAND,public_name:'Sample Atelier',kind:'brand',capabilities:['customization'],state:'active',revision:1,sample:true,platform_onboarded:true,authenticated_business:false,independent_watch_authentication_required:false};

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en;
 test(`the watch preview shows with no brand options in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await page.route('**/api/**',async route=>{
   const request=route.request(),key=`${request.method()} ${new URL(request.url()).pathname}`;
   let answer:{status:number;body:unknown}={status:503,body:{error:{code:'unavailable',request_id:'support-test'}}};
   if(key===`POST ${api}/identity/v1/accounts/refresh`)answer={status:401,body:{error:{code:'unauthorized',request_id:'support-test'}}};
   else if(key===`GET ${api}/catalog/v1/brand-options/brands`)answer={status:200,body:{items:[],next_after:null}};
   else if(key===`GET ${api}/identity/v2/businesses`)answer={status:200,body:{items:[official],total:1,page:1,page_size:25}};
   await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
  });
  const still=page.waitForResponse(response=>new URL(response.url()).pathname==='/watch3d/watch-three-quarter.png');
  await page.goto(`/${locale}/customize`);
  // The still picture is served straight, without a language redirect in front of it.
  expect((await still).status()).toBe(200);
  const showcase=page.locator('.bo-showcase');
  await expect(showcase.getByRole('img',{name:t.watchFace,exact:true})).toBeVisible();
  await expect(showcase.getByText(t.illustration,{exact:true})).toBeVisible();
  await expect(page.locator('.bo-options')).toHaveCount(0);
  const note=page.locator('.bo-awaiting .notice').first();
  await expect(note).toContainText('Sample Atelier');
  // The brand name sits on the note's first line, inside the sentence rather than on a row of its own.
  const offset=await note.evaluate(element=>{
   const name=element.querySelector('bdi')!.getBoundingClientRect(),box=element.getBoundingClientRect();
   return {top:name.top-box.top-parseFloat(getComputedStyle(element).paddingTop),line:name.height};
  });
  expect(offset.top).toBeLessThan(offset.line/2);
 });
}
