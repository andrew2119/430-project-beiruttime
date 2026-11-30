import {expect,test} from '@playwright/test';

/**
 * On a phone the Arabic bracelet fit page stopped answering: the page header sized
 * its title from a measurement that the new size itself changed, so it never settled.
 */
test.use({viewport:{width:390,height:844},isMobile:true,hasTouch:true,contextOptions:{reducedMotion:'reduce'}});

for(const address of ['/ar/care/fit','/en/care/fit','/ar/care/reduction']){
 test(`${address} keeps answering on a phone`,async({page})=>{
  await page.goto(address,{waitUntil:'domcontentloaded'});
  await expect(page.locator('h1')).toBeVisible();
  // A stuck page never runs this, so the wait is bounded from outside the page.
  const fits=await Promise.race([
   page.evaluate(async()=>{
    const seen:string[]=[];
    for(let pass=0;pass<20;pass++){
     await new Promise(done=>setTimeout(done,100));
     seen.push(document.querySelector('.hx-titlerow')?.getAttribute('data-fit')??'');
    }
    return seen;
   }),
   new Promise<'stuck'>(done=>setTimeout(()=>done('stuck'),20000)),
  ]);
  expect(fits).not.toBe('stuck');
  expect(new Set(fits.slice(10)).size).toBe(1);
 });
}
