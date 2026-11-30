import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/*
 * The account greeting matches the person: "Welcome back" for someone who
 * returns, a welcome for someone who has just created their account, and an
 * approved private seller sees their approval with the way to the seller
 * workspace instead of the application. The sidebar has its own row to the
 * application until approval grants the seller role, so the application link is
 * read inside the page.
 */

// The promised wording, written out here so a changed catalog cannot move the expectation with it.
const en={welcome:'Welcome back',welcomeNew:'Welcome to Beirut Time',apply:'Apply to sell privately',approved:'Private seller approved',openWorkspace:'Open seller workspace',
  name:'Your name',email:'Email address',password:'Password',registerSubmit:'Create account'};
const ar:typeof en={welcome:'أهلاً بعودتك',welcomeNew:'أهلاً بك في بيروت تايم',apply:'التقدّم للبيع الفردي',approved:'تمت الموافقة كبائع فردي',openWorkspace:'فتح مساحة البائع',
  name:'اسمك',email:'البريد الإلكتروني',password:'كلمة المرور',registerSubmit:'إنشاء حساب'};

const api='/api/web/v1';
const BUYER='9c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const approved={id:'application-1',subject_id:BUYER,revision:2,status:'approved',identity_name:'Test Buyer',contact:'buyer@example.test',payout_reference:'sample-payout',reason:'',created_at:'2026-11-20T09:00:00Z',updated_at:'2026-11-21T09:00:00Z'};

/** Answers the session and seller application; `signedIn:false` starts as a guest who can create an account. Returns the account bodies sent. */
async function serve(page:Page,{signedIn,application}:{signedIn:boolean;application:unknown}) {
  const sent:unknown[]=[];let open=signedIn;
  await page.route('**/api/**',async route=>{
    const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
    if(key===`POST ${api}/identity/v1/accounts/register`){sent.push(request.postDataJSON());open=true;}
    const answer=key===`POST ${api}/identity/v1/accounts/refresh`?(open?{status:200,body:session}:{status:401,body:{error:{code:'unauthenticated',request_id:'greeting-test'}}})
      :key===`POST ${api}/identity/v1/accounts/register`?{status:200,body:session}
      :key===`GET ${api}/identity/v1/private-seller/applications/me`?{status:200,body:{application}}
      :{status:503,body:{error:{code:'unavailable',request_id:'greeting-test'}}};
    await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
  });
  return sent;
}

for(const {locale,theme} of PREFERENCES){
  const t=locale==='ar'?ar:en;
  test(`a returning person is welcomed back and offered the application in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);await serve(page,{signedIn:true,application:null});
    await page.goto(`/${locale}/account`);
    await expect(page.getByRole('heading',{level:1})).toHaveText(t.welcome);
    await expect(page.locator('main').getByRole('link',{name:t.apply})).toHaveAttribute('href',`/${locale}/seller/verification`);
    await expect(page.getByText(t.approved,{exact:true})).toHaveCount(0);
  });

  test(`a person who has just created their account is welcomed as new in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);const sent=await serve(page,{signedIn:false,application:null});
    await page.goto(`/${locale}/account?mode=register`);
    const main=page.locator('main');
    await main.getByLabel(t.name).fill('Test Buyer');
    await main.getByLabel(t.email).fill('buyer@example.test');
    await main.getByLabel(t.password,{exact:true}).fill('a-unique-passphrase');
    await main.getByRole('button',{name:t.registerSubmit,exact:true}).click();
    await expect(page.getByRole('heading',{level:1})).toHaveText(t.welcomeNew);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({display_name:'Test Buyer',email:'buyer@example.test'});
  });

  test(`an approved private seller sees the approval and the way to the workspace in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);await serve(page,{signedIn:true,application:approved});
    await page.goto(`/${locale}/account`);
    await expect(page.getByText(t.approved,{exact:true})).toBeVisible();
    await expect(page.getByRole('link',{name:t.openWorkspace})).toHaveAttribute('href',`/${locale}/seller/dashboard`);
    await expect(page.locator('main').getByRole('link',{name:t.apply}),'no second application once approved').toHaveCount(0);
  });
}
