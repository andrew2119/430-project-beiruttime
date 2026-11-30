import {chromium,expect,test} from '@playwright/test';
import ar from '../../../features/brand-options/ar.json';
import en from '../../../features/brand-options/en.json';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * On a phone, and under reduced motion, Personalize kept the still picture however the watch was
 * configured until the turn button was pressed, and a loaded watch on a phone never stopped
 * turning. A choice now shows by itself, and the watch rests between choices.
 */

const api='/api/web/v1';
const BRAND_ORG='2b1a0f9e-8d7c-4b6a-9f5e-4d3c2b1a0f9e';
const brand={organization_id:BRAND_ORG,name:{en:'Sample Brand',ar:'علامة تجريبية'},kind:'brand',status:'active',offerings:['color'],sample:true};
const gold={id:'00000000-0000-4000-8000-000000000012',revision:1,kind:'color',component:'case',label:{en:'Sample gold',ar:'ذهب تجريبي'},base_models:['Base-1'],calibers:['CAL-1'],available:true,details:{color:{en:'Gold',ar:'ذهبي'},finish:{en:'Brushed',ar:'مصقول'},coating:null,swatch:'#c9a35c'}};
const DEVICES=[
 {name:'a phone',options:{viewport:{width:390,height:844},isMobile:true,hasTouch:true}},
 {name:'reduced motion',options:{viewport:{width:1440,height:900},reducedMotion:'reduce'}},
] as const;

for(const device of DEVICES)for(const {locale,theme} of PREFERENCES){
 test(`a choice shows on the watch and the watch rests, on ${device.name} in ${locale} ${theme}`,async({baseURL},info)=>{
  test.skip(info.project.name!=='desktop-chromium','the spec brings its own browser and device sizes');
  test.setTimeout(180_000);
  // A runner has no graphics card: the watch is drawn in software.
  const browser=await chromium.launch({args:['--enable-unsafe-swiftshader','--use-angle=swiftshader']});
  try{
   const context=await browser.newContext({...device.options,baseURL});
   await chooseTheme(context,baseURL!,theme);
   const page=await context.newPage();
   await page.route('**/api/**',async route=>{
    const request=route.request(),key=`${request.method()} ${new URL(request.url()).pathname}`;
    let answer:{status:number;body:unknown}={status:503,body:{error:{code:'unavailable',request_id:'support-test'}}};
    if(key===`POST ${api}/identity/v1/accounts/refresh`)answer={status:401,body:{error:{code:'unauthorized',request_id:'support-test'}}};
    else if(key===`GET ${api}/catalog/v1/brand-options/brands`)answer={status:200,body:{items:[brand],next_after:null}};
    else if(key===`GET ${api}/catalog/v1/brand-options/brands/${BRAND_ORG}`)answer={status:200,body:{brand,items:[gold]}};
    await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
   });
   await page.goto(`/${locale}/customize?brand=${BRAND_ORG}&base=Base-1&caliber=CAL-1`);
   const watch=page.locator('.bt-watch3d').first(),turn={en,ar}[locale].turn;
   const option=page.locator('.bo-option').first();
   await expect(option).toBeVisible({timeout:20_000});
   await expect(watch.getByRole('button',{name:turn})).toBeVisible();
   await expect(watch.locator('canvas')).toHaveCount(0);
   await option.locator('.bo-option-title').click();
   await expect(watch).toHaveAttribute('data-ready','true',{timeout:60_000});
   await expect(watch.getByRole('button',{name:turn})).toHaveCount(0);
   const canvas=watch.locator('canvas');
   await page.waitForTimeout(1_500);
   const first=await canvas.screenshot();
   await page.waitForTimeout(1_500);
   expect((await canvas.screenshot()).equals(first),'the watch rests between choices').toBe(true);
  }finally{await browser.close();}
 });
}
