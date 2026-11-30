import {expect,test} from '@playwright/test';

/**
 * A Settings choice drawn by the server looked ready before the page was running,
 * and a tap on it then did nothing. The choices are offered only once the page can
 * answer them.
 */
for(const locale of ['en','ar'] as const){
 test(`the settings choices wait until the page can answer a tap in ${locale}`,async({page,context,baseURL})=>{
  await context.addCookies([{name:'bt-theme',value:'light',url:baseURL!}]);
  let release=()=>{};
  const held=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/_next/static/**/*.js*',async route=>{await held;await route.continue();});
  await page.goto(`/${locale}/settings`,{waitUntil:'commit'});
  const themes=page.locator('.bt-settings-themes button');
  const languages=page.locator('#settings-language .bt-segment-item');
  await expect(themes).toHaveCount(2);
  await expect(languages).toHaveCount(2);
  await expect(themes.nth(1)).toBeVisible();
  const choices=[themes.nth(0),themes.nth(1),languages.nth(0),languages.nth(1)];
  // The button itself must refuse the tap: a group that only calls itself disabled does not.
  for(const choice of choices) await expect(choice,'a choice the page cannot yet answer is not offered').toHaveJSProperty('disabled',true);
  release();
  await themes.nth(1).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  for(const choice of choices) await expect(choice).toHaveJSProperty('disabled',false);
 });
}
