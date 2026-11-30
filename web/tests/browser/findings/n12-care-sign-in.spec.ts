import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * The care pages said to sign in, or that access was gone, with no sign-in button,
 * and cleaning asked the visitor to type a reference. A signed-out visitor now
 * gets a Sign in button that comes back to the same page, and a signed-in
 * customer with no request starts from a business or from their own requests.
 */

const api='/api/web/v1';
const CUSTOMER='6c1e4d2f-3b5a-4c7d-9e8f-1a2b3c4d5e6f';
const customer={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:CUSTOMER,email:'person@example.test',display_name:'Test Person'},principal:{actor:{subject_id:CUSTOMER,session_id:'session-customer',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-customer'};

const COPY={
 en:{signIn:'Sign in',choose:'Choose a business',requests:'Your requests',start:'Start with a business',pages:{cleaning:'Sign in to see your cleaning request',fit:'Sign in to record your wrist size',reduction:'Sign in to see your bracelet request'}},
 ar:{signIn:'تسجيل الدخول',choose:'اختيار منشأة',requests:'طلباتك',start:'ابدأ باختيار منشأة',pages:{cleaning:'سجّل الدخول لعرض طلب التنظيف',fit:'سجّل الدخول لتسجيل مقاس معصمك',reduction:'سجّل الدخول لعرض طلب السوار'}},
} as const;

/** A visitor with no session who can sign in; every other request is an outage. */
async function serve(page:Page){
 await page.route('**/api/**',async route=>{
  const request=route.request(),key=`${request.method()} ${new URL(request.url()).pathname}`;
  const answer=key===`POST ${api}/identity/v1/accounts/login`?{status:200,body:customer}
   // Cleaning reads the customer's current case; this customer has none.
   :key===`GET ${api}/service-operations/v1/care-cases/current`?{status:200,body:{case:null}}
   :key===`POST ${api}/identity/v1/accounts/refresh`?{status:401,body:{error:{code:'unauthorized',request_id:'support-test'}}}
   :{status:503,body:{error:{code:'unavailable',request_id:'support-test'}}};
  await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
 });
}

for(const {locale,theme} of PREFERENCES){
 const copy=COPY[locale];

 for(const care of ['cleaning','fit','reduction'] as const){
  test(`signed-out ${care} offers sign-in and no typed reference in ${locale} ${theme}`,async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   await serve(page);
   await page.goto(`/${locale}/care/${care}`);
   const main=page.locator('main');
   await expect(main.getByRole('heading',{level:2,name:copy.pages[care]})).toBeVisible();
   await expect(main.getByRole('link',{name:copy.signIn,exact:true})).toHaveAttribute('href',`/${locale}/account?next=${encodeURIComponent(`/care/${care}`)}`);
   await expect(main.getByRole('link',{name:copy.choose,exact:true})).toHaveAttribute('href',`/${locale}/services?purpose=servicing`);
   await expect(main.getByRole('textbox')).toHaveCount(0);
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'nothing runs off the side').toBe(true);
  });
 }

 test(`signing in from cleaning comes back to cleaning in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page);
  await page.goto(`/${locale}/care/cleaning`);
  await page.locator('main').getByRole('link',{name:copy.signIn,exact:true}).click();
  await expect(page).toHaveURL(new RegExp(`/${locale}/account\\?next=`));
  await page.locator('main input[name="email"]').fill('person@example.test');
  await page.locator('main input[name="password"]').fill('a-long-test-password');
  await page.locator('main form.account-form button[type="submit"]').first().click();
  await expect(page).toHaveURL(new RegExp(`/${locale}/care/cleaning$`));
  const main=page.locator('main');
  await expect(main.getByRole('heading',{level:2,name:copy.start})).toBeVisible();
  await expect(main.getByRole('link',{name:copy.choose,exact:true})).toBeVisible();
  await expect(main.getByRole('link',{name:copy.requests,exact:true})).toHaveAttribute('href',`/${locale}/custom-requests`);
 });
}
