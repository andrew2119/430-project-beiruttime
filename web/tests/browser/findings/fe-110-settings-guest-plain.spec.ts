import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/*
 * A guest on Settings reads plainly that they are browsing as a guest, what an
 * account is for, and has both "Sign in" and "Create account". The note that
 * appearance and language stay in this browser is said once.
 */

const api='/api/web/v1';
const copy={
  en:{guest:'You are browsing as a guest.',body:'Sign in or create an account to reserve watches and make offers.',signIn:'Sign in',create:'Create account',kept:'Appearance and language are kept in this browser.'},
  ar:{guest:'أنت تتصفح كزائر.',body:'سجّل الدخول أو أنشئ حساباً لحجز الساعات وتقديم العروض.',signIn:'تسجيل الدخول',create:'إنشاء حساب',kept:'تُحفظ تفضيلات المظهر واللغة في هذا المتصفح.'},
} as const;

/** Answers as a signed-out guest; anything else is an outage. */
async function guest(page:Page) {
  await page.route('**/api/**',async route=>{
    const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
    const answer=key===`POST ${api}/identity/v1/accounts/refresh`?{status:401,body:{error:{code:'unauthenticated',request_id:'settings-test'}}}
      :{status:503,body:{error:{code:'unavailable',request_id:'settings-test'}}};
    await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
  });
}

for(const {locale,theme} of PREFERENCES){
  const t=copy[locale];
  test(`a guest reads plainly what an account is for and has both choices in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);await guest(page);
    await page.goto(`/${locale}/settings`);
    const profile=page.locator('#settings-profile');
    await expect(profile.getByText(t.guest,{exact:true})).toBeVisible();
    await expect(profile.getByText(t.body,{exact:true})).toBeVisible();
    await expect(profile.getByRole('link',{name:t.signIn,exact:true})).toHaveAttribute('href',`/${locale}/account`);
    await expect(profile.getByRole('link',{name:t.create,exact:true})).toHaveAttribute('href',`/${locale}/account?mode=register`);
    await expect(page.locator('main').getByText(t.kept,{exact:true}),'the browser note is said once').toHaveCount(1);
  });

  test(`Create account from Settings opens that tab in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);await guest(page);
    await page.goto(`/${locale}/settings`);
    await page.locator('#settings-profile').getByRole('link',{name:t.create,exact:true}).click();
    await expect(page).toHaveURL(new RegExp(`/${locale}/account\\?mode=register$`));
    await expect(page.locator('main').getByRole('radio',{name:t.create,exact:true})).toHaveAttribute('aria-checked','true');
  });
}
