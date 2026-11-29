import {expect,test} from '@playwright/test';
import {OPERATIONS_PAGES,operationsTabRow,OPERATOR,serveOperations} from '../fixtures/operations';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * FE-95: the operations pages share one tab bar: the same tabs in the same
 * order on each, with the page being read marked. A queue page belongs to the
 * desk.
 */

const SCREENS=[
 {path:'/operations/dashboard',current:'/operations/dashboard'},
 {path:'/operations/dashboard/queues/verification',current:'/operations/dashboard'},
 {path:'/operations/verification',current:'/operations/verification'},
 {path:'/operations/moderation',current:'/operations/moderation'},
 {path:'/operations/inspections',current:'/operations/inspections'},
 {path:'/operations/auction-exceptions',current:'/operations/auction-exceptions'},
 {path:'/operations/audit',current:'/operations/audit'},
] as const;

for(const {locale,theme} of PREFERENCES){
 for(const screen of SCREENS){
  test(`the operations tab bar is the same on ${screen.path} in ${locale} ${theme}`,async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   await serveOperations(page,OPERATOR);
   await page.goto(`/${locale}${screen.path}`);
   const row=operationsTabRow(page);
   await expect(row).toHaveCount(1);
   await expect(row.locator('.hx-tab-label')).toHaveText(OPERATIONS_PAGES.map(entry=>entry.tab[locale]));
   for(const [index,entry] of OPERATIONS_PAGES.entries())await expect(row.locator('a').nth(index)).toHaveAttribute('href',`/${locale}${entry.href}`);
   await expect(row.locator('a[aria-current="page"]')).toHaveCount(1);
   await expect(row.locator('a[aria-current="page"]')).toHaveAttribute('href',`/${locale}${screen.current}`);
   await expect(page.locator('nav.business-tabs'),'no second tab bar').toHaveCount(0);
  });
 }

 test(`choosing a tab moves between operations pages in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serveOperations(page,OPERATOR);
  await page.goto(`/${locale}/operations/dashboard`);
  const row=operationsTabRow(page);
  for(const href of ['/operations/verification','/operations/moderation','/operations/inspections','/operations/auction-exceptions','/operations/audit']){
   await row.locator(`a[href="/${locale}${href}"]`).click();
   await expect(page).toHaveURL(new RegExp(`/${locale}${href}$`));
   await expect(row.locator('a[aria-current="page"]')).toHaveAttribute('href',`/${locale}${href}`);
  }
 });
}
