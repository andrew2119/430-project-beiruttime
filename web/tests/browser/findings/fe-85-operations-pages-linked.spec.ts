import {expect,test,type Locator,type Page} from '@playwright/test';
import {BUYER,OPERATIONS_PAGES,OPERATOR,serveOperations} from '../fixtures/operations';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * FE-85: no operations page is reachable only by typing its address. An
 * operator finds every one under Operations in the sidebar and in the phone
 * menu, with the current page marked; a person without the operator role is
 * offered none of them.
 */

const HEADING={en:'Operations',ar:'العمليات'} as const;
const BROWSE={en:'Browse watches',ar:'تصفّح الساعات'} as const;

/** The Operations group lists every page, in order, and marks the one being read. */
async function expectOperations(menu:Locator,locale:'en'|'ar',current:string){
 const group=menu.locator(`.bt-navigation-group[aria-label="${HEADING[locale]}"]`);
 await expect(group.locator('.bt-destination-label')).toHaveText(OPERATIONS_PAGES.map(entry=>entry.menu[locale]));
 for(const [index,entry] of OPERATIONS_PAGES.entries())await expect(group.locator('a').nth(index)).toHaveAttribute('href',`/${locale}${entry.href}`);
 await expect(group.locator('a[aria-current="page"]')).toHaveCount(1);
 await expect(group.locator('a[aria-current="page"]')).toHaveAttribute('href',`/${locale}${current}`);
}

const openPhoneMenu=async(page:Page)=>{
 await page.locator('.bt-shell-topbar button[aria-haspopup="dialog"]').click();
 return page.locator('.bt-navigation-sheet');
};

for(const {locale,theme} of PREFERENCES){
 test(`an operator reaches every operations page from the sidebar in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serveOperations(page,OPERATOR);
  await page.goto(`/${locale}/operations/inspections`);
  const rail=page.locator('.bt-shell-rail');
  await expectOperations(rail,locale,'/operations/inspections');
  for(const entry of OPERATIONS_PAGES){
   await rail.locator(`.bt-shell-navigation a[href="/${locale}${entry.href}"]`).click();
   await expect(page).toHaveURL(new RegExp(`/${locale}${entry.href}$`));
   await expectOperations(rail,locale,entry.href);
  }
 });

 test(`an operator reaches every operations page from the phone menu in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await page.setViewportSize({width:390,height:844});
  await chooseTheme(context,baseURL!,theme);
  await serveOperations(page,OPERATOR);
  await page.goto(`/${locale}/operations/inspections`);
  // The page offers the operator's next step only once the session is restored.
  await expect(page.locator(`main a[href="/${locale}/operations/verification"]`).first()).toBeVisible();
  const sheet=await openPhoneMenu(page);
  await expectOperations(sheet,locale,'/operations/inspections');
  await sheet.locator(`a[href="/${locale}/operations/moderation"]`).click();
  await expect(page).toHaveURL(new RegExp(`/${locale}/operations/moderation$`));
 });

 test(`a buyer is offered no operations page in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serveOperations(page,BUYER);
  await page.goto(`/${locale}/operations/inspections`);
  const rail=page.locator('.bt-shell-rail');
  await expect(rail.locator('.bt-profile-name'),'the buyer session is restored').toHaveText('Test Person');
  await expect(page.locator('main').getByRole('link',{name:BROWSE[locale]})).toHaveAttribute('href',`/${locale}/watches`);
  await expect(rail.locator(`.bt-navigation-group[aria-label="${HEADING[locale]}"]`)).toHaveCount(0);
  await expect(page.locator('a[href*="/operations/"]')).toHaveCount(0);

  await page.setViewportSize({width:390,height:844});
  const sheet=await openPhoneMenu(page);
  await expect(sheet.locator('.bt-shell-navigation')).toBeVisible();
  await expect(sheet.locator('a[href*="/operations/"]')).toHaveCount(0);
 });
}
