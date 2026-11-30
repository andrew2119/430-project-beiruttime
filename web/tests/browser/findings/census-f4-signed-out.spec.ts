import {expect,test} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/*
 * A visitor with no sign-in who opens the business job page is asked to sign in
 * and is brought back to it. A signed-out visitor was never refused anything,
 * so the page never tells them their access was denied.
 */

const REFUSAL=/Current access denied|رُفض الوصول الحالي/;

for(const {locale,theme} of PREFERENCES){
 test(`a signed-out visitor to business work is asked to sign in, in ${locale} ${theme}`,async({page,context,baseURL},testInfo)=>{
  await chooseTheme(context,baseURL!,theme);
  await page.route('**/api/**',route=>route.fulfill({status:401,contentType:'application/json',body:JSON.stringify({error:{code:'unauthenticated',request_id:'finding-test'}})}));
  for(const width of [1440,390]){
   await page.setViewportSize({width,height:900});
   await page.goto(`/${locale}/business/work`);
   const main=page.getByRole('main');
   const signIn=main.getByRole('link',{name:locale==='ar'?'تسجيل الدخول':'Sign in',exact:true});
   await expect(signIn).toBeVisible();
   expect(decodeURIComponent(await signIn.getAttribute('href')??''),'sign-in returns to this page').toContain('/business/work');
   await expect(main.getByText(REFUSAL)).toHaveCount(0);
   await expect(main.locator('form'),'no job form is offered without a sign-in').toHaveCount(0);
   expect(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth),'nothing runs off the side').toBeLessThanOrEqual(0);
   await page.screenshot({path:testInfo.outputPath(`census-f4-signed-out-${locale}-${theme}-${width}.png`),fullPage:true});
  }
 });
}
