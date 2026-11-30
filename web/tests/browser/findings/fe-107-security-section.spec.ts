import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/*
 * Account and Settings both show a Security section: "Two-factor sign-in"
 * opens /account/security, and "Change password" opens the change-password
 * form, on the account page directly or from Settings by its address.
 */

// The promised wording, written out here so a changed catalog cannot move the expectation with it.
const en={security:'Account security',twoFactor:'Two-factor sign-in',changePassword:'Change password',currentPassword:'Current password',newPassword:'New password',twoFactorTitle:'Account security'};
const ar:typeof en={security:'أمان الحساب',twoFactor:'تسجيل الدخول بخطوتين',changePassword:'تغيير كلمة المرور',currentPassword:'كلمة المرور الحالية',newPassword:'كلمة المرور الجديدة',twoFactorTitle:'أمان الحساب'};

const api='/api/web/v1';
const BUYER='7d6c5b4a-3e2f-4c1b-8d9e-8f7a6b5c4d3e';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};

/** Signs the buyer in with no seller application; anything else is an outage. */
async function signedIn(page:Page) {
  await page.route('**/api/**',async route=>{
    const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
    const answer=key===`POST ${api}/identity/v1/accounts/refresh`?{status:200,body:session}
      :key===`GET ${api}/identity/v1/private-seller/applications/me`?{status:200,body:{application:null}}
      :{status:503,body:{error:{code:'unavailable',request_id:'security-test'}}};
    await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
  });
}

for(const {locale,theme} of PREFERENCES){
  const t=locale==='ar'?ar:en;
  test(`the account page has a Security section whose button opens the password form in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);await signedIn(page);
    await page.goto(`/${locale}/account`);
    const security=page.getByRole('region',{name:t.security});
    await expect(security).toBeVisible();
    await expect(security.getByRole('link',{name:t.twoFactor})).toHaveAttribute('href',`/${locale}/account/security`);
    const current=security.getByLabel(t.currentPassword),form=security.locator('.bt-fold');
    // A closed section clips its content to no height and takes it out of use.
    await expect(form,'the closed form takes no room').toHaveCSS('height','0px');
    await expect(form).toHaveJSProperty('inert',true);
    const open=security.getByRole('button',{name:t.changePassword});
    await expect(open).toHaveAttribute('aria-expanded','false');
    await open.click();
    await expect(open).toHaveAttribute('aria-expanded','true');
    await expect(form).toHaveJSProperty('inert',false);
    // On a small screen the opened form can start below the fold; a person scrolls to it.
    await current.scrollIntoViewIfNeeded();
    await expect(current).toBeInViewport();
    await expect(security.getByLabel(t.newPassword)).toBeVisible();
  });

  test(`Settings has the same Security section and its change-password way opens the form in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);await signedIn(page);
    await page.goto(`/${locale}/settings`);
    const security=page.locator('#settings-security');
    await expect(security.getByRole('heading',{level:2})).toHaveText(locale==='ar'?'الأمان':'Security');
    await expect(security.getByRole('link',{name:t.twoFactor})).toHaveAttribute('href',`/${locale}/account/security`);
    const change=security.getByRole('link',{name:t.changePassword});
    await expect(change).toHaveAttribute('href',`/${locale}/account#change-password`);
    await expect(change,'it is drawn as a button').toHaveAttribute('data-variant','outline');
    const link=await security.getByRole('link',{name:t.twoFactor}).boundingBox(),button=await change.boundingBox();
    expect(button!.y-(link!.y+link!.height),'the button stands apart from the link above it').toBeGreaterThanOrEqual(8);
    await change.click();
    await expect(page).toHaveURL(new RegExp(`/${locale}/account#change-password$`));
    const opened=page.getByRole('region',{name:t.security});
    await expect(opened.getByRole('button',{name:t.changePassword})).toHaveAttribute('aria-expanded','true');
    await expect(opened.getByLabel(t.currentPassword)).toBeInViewport();
  });

  test(`two-factor sign-in opens its own page in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);await signedIn(page);
    await page.goto(`/${locale}/account`);
    await page.getByRole('region',{name:t.security}).getByRole('link',{name:t.twoFactor}).click();
    await expect(page).toHaveURL(new RegExp(`/${locale}/account/security$`));
    await expect(page.getByRole('heading',{level:1,name:t.twoFactorTitle})).toBeVisible();
  });
}
