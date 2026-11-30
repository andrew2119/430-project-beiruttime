import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/*
 * A buyer who comes to sign in from a watch reads which watch they are
 * reserving and that the account is free. Each tab's button says what it
 * does, the password rule shows only where a password is chosen, and creating
 * an account links to the terms and privacy notice. A tab chosen while the
 * sign-in check is still running stays chosen, with what was typed.
 */

// The promised wording, written out here so a changed catalog cannot move the expectation with it.
const en={reserveTitle:'Sign in to reserve Rolex Explorer 36',reserveIntro:'Creating an account is free. You return to the watch as soon as you are signed in.',
  signinSubmit:'Sign in',registerSubmit:'Create account',recoverySubmit:'Ask for a password link',register:'Create account',recovery:'Recover access',
  passwordHint:'Use a unique password of 12–128 characters.',termsLead:'Before you join, read the',termsLink:'terms and privacy notice',
  checking:'Loading your private records…',email:'Email address'};
const ar:typeof en={reserveTitle:'سجّل الدخول لحجز Rolex Explorer 36',reserveIntro:'إنشاء الحساب مجاني. تعود إلى الساعة فور تسجيل الدخول.',
  signinSubmit:'تسجيل الدخول',registerSubmit:'إنشاء حساب',recoverySubmit:'طلب رابط كلمة المرور',register:'إنشاء حساب',recovery:'استعادة الوصول',
  passwordHint:'استخدم كلمة مرور فريدة من ١٢ إلى ١٢٨ حرفاً.',termsLead:'قبل الانضمام، اطّلع على',termsLink:'الشروط وإشعار الخصوصية',
  checking:'جارٍ تحميل سجلاتك الخاصة…',email:'البريد الإلكتروني'};

const api='/api/web/v1';
const WATCH='8b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e';
const detail={id:WATCH,revision:1,title:'Rolex Explorer 36',brand:'Rolex',model:'Explorer',location:'Beirut',price:{amount:'7200.00',currency:'USD'},sale_mode:'buy_now',sale_state:'available',thumbnail:null,published_at:'2026-11-01T00:00:00Z',ends_at:null,demo:true,description:'',condition:'',included_items:[],modified:false,modified_parts:[],photos:[],seller:{display_name:'Seller',kind:'private',completed_sales:null,joined_at:null},assurance:{kind:'private_inspection',status:'pending'}};

/** Answers as a signed-out guest with the chosen watch served; anything else is an outage.
 * With `hold`, the sign-in check stays open until it is released. */
async function guest(page:Page,{hold=false}:{hold?:boolean}={}) {
  let release=()=>{},ask=()=>{};
  const held=new Promise<void>(resolve=>{release=resolve;}),asked=new Promise<void>(resolve=>{ask=resolve;});
  await page.route('**/api/**',async route=>{
    const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
    if(key===`POST ${api}/identity/v1/accounts/refresh`){ask();if(hold)await held;}
    const answer=key===`POST ${api}/identity/v1/accounts/refresh`?{status:401,body:{error:{code:'unauthenticated',request_id:'sign-in-test'}}}
      :key===`GET ${api}/catalog/v1/discovery/watches/${WATCH}`?{status:200,body:detail}
      :{status:503,body:{error:{code:'unavailable',request_id:'sign-in-test'}}};
    await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
  });
  return {asked,release};
}

for(const {locale,theme} of PREFERENCES){
  const t=locale==='ar'?ar:en;
  test(`signing in from a watch names it and says the account is free in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);await guest(page);
    await page.goto(`/${locale}/account?next=${encodeURIComponent(`/watches/${WATCH}`)}`);
    await expect(page.getByRole('heading',{level:1})).toHaveText(t.reserveTitle);
    await expect(page.getByText(t.reserveIntro,{exact:true})).toBeVisible();
  });

  test(`each tab's button says what it does and only choosing a password shows the rule in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);await guest(page);
    await page.goto(`/${locale}/account`);
    const main=page.locator('main'),tabs=main.getByRole('radiogroup');
    await expect(main.getByRole('button',{name:t.signinSubmit,exact:true})).toBeVisible();
    await expect(main.getByText(t.checking,{exact:true}),'the page is live and the sign-in check is done').toHaveCount(0);
    await expect(main.getByText(t.passwordHint,{exact:true}),'signing in does not choose a password').toHaveCount(0);
    await expect(main.getByRole('link',{name:t.termsLink})).toHaveCount(0);
    await tabs.getByRole('radio',{name:t.register,exact:true}).click();
    await expect(main.getByRole('button',{name:t.registerSubmit,exact:true})).toBeVisible();
    await expect(main.getByText(t.passwordHint,{exact:true})).toBeVisible();
    const terms=main.getByRole('link',{name:t.termsLink});
    await expect(terms).toHaveAttribute('href',`/${locale}/help#help-terms`);
    await expect(terms.locator('xpath=..')).toContainText(t.termsLead);
    await tabs.getByRole('radio',{name:t.recovery,exact:true}).click();
    await expect(main.getByRole('button',{name:t.recoverySubmit,exact:true})).toBeVisible();
    await expect(main.getByText(t.passwordHint,{exact:true})).toHaveCount(0);
  });

  test(`a tab chosen while the sign-in check is running stays chosen with what was typed in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);const check=await guest(page,{hold:true});
    await page.goto(`/${locale}/account`);
    await check.asked;
    const main=page.locator('main');
    await main.getByRole('radiogroup').getByRole('radio',{name:t.register,exact:true}).click();
    const email=main.getByRole('textbox',{name:t.email});
    await email.fill('buyer@example.test');
    await expect(main.getByText(t.checking,{exact:true}),'the sign-in check is still open').toBeVisible();
    check.release();
    await expect(main.getByText(t.checking,{exact:true})).toHaveCount(0);
    await expect(main.getByRole('button',{name:t.registerSubmit,exact:true})).toBeVisible();
    await expect(email).toHaveValue('buyer@example.test');
  });
}
