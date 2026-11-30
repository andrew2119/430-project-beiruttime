import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/*
 * A buyer who cannot sign in asks for a password link and reads plainly what
 * happens on the demo: no email is sent and who can give them the link. The
 * outside account address is a real page that says it is not available and
 * leads to sign-in with email.
 */

// The promised wording, written out here so a changed catalog cannot move the expectation with it.
const en={recovery:'Recover access',intro:'Enter the email you signed up with to ask for a link to choose a new password. This is a demo, so no email is sent.',
  submit:'Ask for a password link',sent:'Your request was received. This is a demo, so no email is sent: ask the Beirut Time team for help getting a password link.',
  email:'Email address',outsideTitle:'Sign in with another account',outsideHeading:'Use your email and password',
  outsideBody:'This demo is not connected to an outside sign-in provider. Sign in with your email, or create a free account.',outsideOpen:'Sign in with email',signin:'Sign in',internal:/mailbox|operator|simulated/i};
const ar:typeof en={recovery:'استعادة الوصول',intro:'أدخل البريد الإلكتروني الذي سجّلت به لطلب رابط لاختيار كلمة مرور جديدة. هذا عرض تجريبي، فلا تُرسل أي رسالة بريد إلكتروني.',
  submit:'طلب رابط كلمة المرور',sent:'استلمنا طلبك. هذا عرض تجريبي، فلا تُرسل أي رسالة بريد إلكتروني: اطلب من فريق بيروت تايم مساعدتك في الحصول على رابط كلمة المرور.',
  email:'البريد الإلكتروني',outsideTitle:'تسجيل الدخول بحساب آخر',outsideHeading:'استخدم بريدك الإلكتروني وكلمة المرور',
  outsideBody:'هذا العرض التجريبي غير متصل بمزوّد خارجي لتسجيل الدخول. سجّل الدخول ببريدك الإلكتروني، أو أنشئ حساباً مجانياً.',outsideOpen:'تسجيل الدخول بالبريد الإلكتروني',signin:'تسجيل الدخول',internal:/صندوق البريد|مشغّل/};

const api='/api/web/v1';
/** Answers as a signed-out guest and accepts a request for a password link. Returns the requests sent. */
async function guest(page:Page) {
  const sent:unknown[]=[];
  await page.route('**/api/**',async route=>{
    const request=route.request(),key=`${request.method()} ${new URL(request.url()).pathname}`;
    if(key===`POST ${api}/identity/v1/accounts/recovery`)sent.push(request.postDataJSON());
    const answer=key===`POST ${api}/identity/v1/accounts/refresh`?{status:401,body:{error:{code:'unauthenticated',request_id:'get-back-in'}}}
      :key===`POST ${api}/identity/v1/accounts/recovery`?{status:202,body:{accepted:true}}
      :{status:503,body:{error:{code:'unavailable',request_id:'get-back-in'}}};
    await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
  });
  return sent;
}

for(const {locale,theme} of PREFERENCES){
  const t=locale==='ar'?ar:en;
  test(`asking for a password link says no email is sent on the demo in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);const sent=await guest(page);
    await page.goto(`/${locale}/account`);
    const main=page.locator('main');
    // The tab is drawn before the page can answer it, so an early click is lost: choose it until it holds.
    const tab=main.getByRole('radiogroup').getByRole('radio',{name:t.recovery,exact:true});
    await expect(async()=>{await tab.click();await expect(tab).toBeChecked({timeout:1000});}).toPass({timeout:15000});
    await expect(main.getByText(t.intro,{exact:true})).toBeVisible();
    await main.getByRole('textbox',{name:t.email}).fill('buyer@example.test');
    await main.getByRole('button',{name:t.submit,exact:true}).click();
    await expect(main.getByRole('status').filter({hasText:t.sent})).toBeVisible();
    await expect(main).not.toContainText(t.internal);
    expect(sent).toEqual([{email:'buyer@example.test',locale}]);
  });

  test(`the outside account address says it is unavailable and leads to email sign-in in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);await guest(page);
    const arrived=await page.goto(`/${locale}/account/external`);
    expect(arrived?.status()).toBe(200);
    await expect(page.getByRole('heading',{level:1})).toHaveText(t.outsideTitle);
    await expect(page.getByRole('heading',{name:t.outsideHeading})).toBeVisible();
    await expect(page.getByText(t.outsideBody,{exact:true})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'the page fits the screen').toBe(true);
    // A click made while the page is still starting can be lost: follow the link until the address changes.
    const account=new RegExp(`/${locale}/account$`);
    await expect(async()=>{
      if(!account.test(page.url()))await page.locator('main').getByRole('link',{name:t.outsideOpen,exact:true}).click({timeout:1000});
      await expect(page).toHaveURL(account,{timeout:3000});
    }).toPass({timeout:15000});
    await expect(page.locator('main').getByRole('button',{name:t.signin,exact:true})).toBeVisible();
  });
}
