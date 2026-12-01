import {chromium,expect,test} from '@playwright/test';
import ar from '../../../features/brand-options/ar.json';
import en from '../../../features/brand-options/en.json';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * On a computer that draws the watch slowly, the idle turn redrew it without end
 * and the rest of the page waited: a one second retry ran seconds late. The watch
 * now rests when it cannot be turned smoothly. A computer that can only draw it
 * in software keeps the still picture until the person asks for the live watch.
 */

const api='/api/web/v1';
/** Each frame is held this long, well under twenty frames a second on any runner. */
const FRAME_MS=150;

for(const {locale,theme} of PREFERENCES){
 test(`the watch rests on a slow computer in ${locale} ${theme}`,async({baseURL},info)=>{
  test.skip(info.project.name!=='desktop-chromium','the spec brings its own browser and size');
  test.setTimeout(180_000);
  // A runner has no graphics card: the watch is drawn in software.
  const browser=await chromium.launch({args:['--enable-unsafe-swiftshader','--use-angle=swiftshader']});
  try{
   const context=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'no-preference',baseURL});
   await chooseTheme(context,baseURL!,theme);
   await context.addInitScript(frameMs=>{
    window.requestAnimationFrame=callback=>window.setTimeout(()=>callback(performance.now()),frameMs);
    window.cancelAnimationFrame=id=>window.clearTimeout(id);
   },FRAME_MS);
   const page=await context.newPage();
   await page.route('**/api/**',async route=>{
    const request=route.request(),key=`${request.method()} ${new URL(request.url()).pathname}`;
    let answer:{status:number;body:unknown}={status:503,body:{error:{code:'unavailable',request_id:'support-test'}}};
    if(key===`POST ${api}/identity/v1/accounts/refresh`)answer={status:401,body:{error:{code:'unauthorized',request_id:'support-test'}}};
    else if(key===`GET ${api}/catalog/v1/brand-options/brands`)answer={status:200,body:{items:[],next_after:null}};
    await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
   });
   await page.goto(`/${locale}/customize`);
   const watch=page.locator('.bt-watch3d').first();
   const turn=watch.getByRole('button',{name:(locale==='ar'?ar:en).turn,exact:true});
   await expect(turn).toBeVisible({timeout:30_000});
   await expect(watch.locator('canvas')).toHaveCount(0);
   await turn.click();
   await expect(watch).toHaveAttribute('data-ready','true',{timeout:60_000});
   const canvas=watch.locator('canvas');
   // Five slow frames end the idle turn; the wait leaves room for the slowest runner.
   await expect(async()=>{
    const first=await canvas.screenshot();
    await page.waitForTimeout(1_500);
    expect((await canvas.screenshot()).equals(first),'the watch rests').toBe(true);
   }).toPass({timeout:60_000});
  }finally{await browser.close();}
 });
}
