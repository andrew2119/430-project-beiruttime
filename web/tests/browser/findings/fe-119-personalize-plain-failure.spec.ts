import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import en from '../../../features/brand-options/en.json';
import ar from '../../../features/brand-options/ar.json';

/*
 * Personalize answered an outage with a retry that never worked, above a disabled
 * form and with no support reference. After a failed retry it now says the page is
 * not available, gives the reference, keeps the retry and links the pages that are.
 */

/** Every request is an outage and nobody is signed in. */
async function serve(page:Page){
 await page.route('**/api/**',async route=>{
  const signedOut=new URL(route.request().url()).pathname.endsWith('/accounts/refresh');
  await route.fulfill({status:signedOut?401:503,contentType:'application/json',body:JSON.stringify({error:{code:signedOut?'unauthorized':'unavailable',request_id:'support-test'}})});
 });
}

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en;

 test(`a second failure names the open pages and drops the empty form in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page);
  await page.goto(`/${locale}/customize`);
  const main=page.locator('main');
  await main.getByRole('button',{name:t.retry,exact:true}).click();
  await expect(main.getByRole('alert').getByText(t.outTitle,{exact:true})).toBeVisible();
  await expect(main.getByText(t.outBody,{exact:true})).toBeVisible();
  await expect(main).toContainText('support-test');
  await expect(main.getByRole('link',{name:t.privateRequests,exact:true})).toHaveAttribute('href',`/${locale}/custom-requests`);
  await expect(main.getByRole('link',{name:t.officialCare,exact:true})).toHaveAttribute('href',`/${locale}/services`);
  await expect(main.locator('.bo-layout')).toHaveCount(0);
  await expect(main.getByRole('button',{name:t.retry,exact:true})).toHaveCount(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'nothing runs off the side').toBe(true);
 });
}
