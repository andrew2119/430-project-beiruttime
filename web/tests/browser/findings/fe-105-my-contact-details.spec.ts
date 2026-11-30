import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/*
 * A person's own email and phone verification lives on their account page as
 * "My contact details", linked from the seller application as "Verify your
 * email or phone". A pending code's deadline reads in Beirut time; the history
 * page reads as the applicant's own verification requests; and the business
 * pages no longer show the person's own contacts.
 */

// The promised wording, written out here so a changed catalog cannot move the expectation with it.
// The deadline below is the worked example: 10:30 UTC reads 12:30 in Beirut.
const en={contactsTitle:'My contact details',contactsIntro:'Verify the email and phone we use to reach you. Only you can see them.',expires:'Expires at 28 Nov 2026, 12:30 PM Beirut',deadline:'28 Nov 2026, 12:30 PM Beirut',
  verifyContact:'Verify your email or phone',contactsMoved:'Your contact details are now on your account',openContacts:'Open my contact details',requestsTitle:'Your verification requests'};
const ar:typeof en={contactsTitle:'بيانات الاتصال الخاصة بي',contactsIntro:'تحقّق من البريد الإلكتروني والهاتف اللذين نتواصل معك عبرهما. لا يراهما أحد سواك.',expires:'ينتهي عند ٢٨ تشرين الثاني ٢٠٢٦، ١٢:٣٠ م بتوقيت بيروت',deadline:'٢٨ تشرين الثاني ٢٠٢٦، ١٢:٣٠ م بتوقيت بيروت',
  verifyContact:'تحقّق من بريدك الإلكتروني أو هاتفك',contactsMoved:'بيانات الاتصال الخاصة بك أصبحت في حسابك',openContacts:'فتح بيانات الاتصال الخاصة بي',requestsTitle:'طلبات التحقق الخاصة بك'};

const api='/api/web/v1';
const BUYER='5b4a3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
// 10:30 UTC on 28 November is 12:30 in Beirut.
const contacts={revision:2,email:'buyer@example.test',phone:null,email_verified:false,phone_verified:false,pending_challenge:{id:'challenge-1',state:'pending',expires_at:'2026-11-28T10:30:00Z',delivery_mode:'delivery_pending'}};

/** Signs the buyer in and answers their contacts and empty application; anything else is an outage. */
async function signedIn(page:Page) {
  await page.route('**/api/**',async route=>{
    const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
    const answer=key===`POST ${api}/identity/v1/accounts/refresh`?{status:200,body:session}
      :key===`GET ${api}/identity/v1/contacts`?{status:200,body:contacts}
      :key===`GET ${api}/identity/v1/private-seller/applications/me`?{status:200,body:{application:null}}
      :{status:503,body:{error:{code:'unavailable',request_id:'contacts-test'}}};
    await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
  });
}

for(const {locale,theme} of PREFERENCES){
  const t=locale==='ar'?ar:en;
  test(`the account page has My contact details with the deadline in Beirut time in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);await signedIn(page);
    await page.goto(`/${locale}/account`);
    const own=page.getByRole('region',{name:t.contactsTitle});
    await expect(own).toBeVisible();
    await expect(own.getByText(t.contactsIntro,{exact:true})).toBeVisible();
    const deadline=own.locator('time[datetime="2026-11-28T10:30:00Z"]');
    await expect(deadline).toBeVisible();
    await expect(deadline).toHaveText(t.deadline);
    await expect(own.locator('p').filter({has:page.locator('time[datetime="2026-11-28T10:30:00Z"]')})).toHaveText(t.expires);
  });

  test(`the seller application links to My contact details in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);await signedIn(page);
    await page.goto(`/${locale}/seller/verification`);
    const verify=page.getByRole('link',{name:t.verifyContact});
    await expect(verify).toHaveAttribute('href',`/${locale}/account#contact-details`);
    await verify.click();
    await expect(page.getByRole('region',{name:t.contactsTitle})).toBeVisible();
  });

  test(`Open my contact details lands on the section in ${locale} ${theme}`,async({page,context,baseURL})=>{
    // A short phone screen, so the section starts below what is first shown.
    await page.setViewportSize({width:390,height:600});
    await chooseTheme(context,baseURL!,theme);await signedIn(page);
    const heading=page.getByRole('heading',{name:t.contactsTitle});
    await page.goto(`/${locale}/business/contacts`);
    await page.getByRole('link',{name:t.openContacts}).click();
    await expect(heading).toBeInViewport();
    // The same address opened afresh, where the section is drawn only after the session is restored.
    await page.goto('about:blank');
    await page.goto(`/${locale}/account#contact-details`);
    await expect(heading).toBeInViewport();
  });

  test(`business pages point to the account and the history reads as the applicant's own in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);await signedIn(page);
    await page.goto(`/${locale}/business/contacts`);
    await expect(page.getByRole('heading',{name:t.contactsMoved})).toBeVisible();
    await expect(page.getByRole('link',{name:t.openContacts})).toHaveAttribute('href',`/${locale}/account#contact-details`);
    await expect(page.locator('main').getByText(contacts.email),'the business page no longer shows the person\'s own email').toHaveCount(0);
    await page.goto(`/${locale}/business/review-history`);
    await expect(page.getByRole('heading',{level:1,name:t.requestsTitle})).toBeVisible();
  });
}
