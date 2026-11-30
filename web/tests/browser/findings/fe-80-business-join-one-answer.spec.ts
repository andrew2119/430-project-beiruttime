import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * FE-80: someone outside every business gets one plain answer on how businesses
 * join (the site has no sign-up and offers no contact link), and a business team's workshop intake reads as a workshop, not a technical
 * queue: its menu entry says "Workshop intake" and an empty list says no watch
 * is recorded yet.
 */

const api='/api/web/v1';
const BUYER='5b0f3c1e-2a4d-4e6f-8a9b-0c1d2e3f4a5b',MEMBER='6c1e4d2f-3b5a-4c7d-9e8f-1a2b3c4d5e6f',ORG='8e7f6a5b-4c3d-4e2f-9a1b-0c9d8e7f6a5b';
const person=(id:string,principal:object)=>({access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id,email:'person@example.test',display_name:'Test Person'},principal,access_fingerprint:`fingerprint-${id}`});
const buyer=person(BUYER,{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]});
const dealer=person(MEMBER,{actor:{subject_id:MEMBER,session_id:'session-2',organization_id:ORG},roles:['dealer'],permissions:[],organizations:[ORG],organization_grants:[{organization_id:ORG,roles:['dealer'],permissions:[]}]});
const directory={items:[{id:ORG,public_name:'Sample Dealer',kind:'dealer',capabilities:['sales','servicing'],state:'active',revision:2,sample:true,platform_onboarded:true,authenticated_business:true,independent_watch_authentication_required:false}],page:1,page_size:25,total:1};

const COPY={
 en:{joinAsk:'Dealers and brands cannot sign up on this site. The Beirut Time team adds businesses.',membersOnly:'Workshop intake is for business teams',membersOnlyBody:'Brands and dealers on Beirut Time record the watches they receive for service here.',empty:'No watches recorded yet',emptyBody:'Each watch your business receives for service appears here once you record it.',list:'Recorded watches',queue:'Review queue',technical:'live empty queue',menu:'Workshop intake'},
 ar:{joinAsk:'لا يوجد تسجيل للتجار والعلامات على هذا الموقع. فريق بيروت تايم هو من يضيف الأنشطة التجارية.',membersOnly:'استلام الورشة مخصّص لفرق الأنشطة التجارية',membersOnlyBody:'هنا تسجّل العلامات التجارية والتجار على بيروت تايم الساعات التي تستلمها للخدمة.',empty:'لم تُسجَّل أي ساعة بعد',emptyBody:'تظهر هنا كل ساعة يستلمها نشاطك للخدمة بعد أن تسجّلها.',list:'الساعات المسجّلة',queue:'قائمة المراجعة',technical:'قائمة مباشرة فارغة',menu:'استلام الورشة'},
} as const;

/** Signs the given person in (none means a guest) and answers the pages' own requests; anything else is an outage. */
async function serve(page:Page,who?:unknown){
 await page.route('**/api/**',async route=>{
  const request=route.request(),url=new URL(request.url()),key=`${request.method()} ${url.pathname}`;
  const answer=key===`POST ${api}/identity/v1/accounts/refresh`?(who?{status:200,body:who}:{status:401,body:{error:{code:'unauthorized',request_id:'support-test'}}})
   :key===`GET ${api}/identity/v2/businesses`?{status:200,body:directory}
   :key===`GET ${api}/service-operations/v1/intake/records`&&url.searchParams.get('organization_id')===ORG?{status:200,body:{items:[],next_offset:null}}
   :key===`GET ${api}/service-operations/v1/authorized-work/jobs`&&url.searchParams.get('organization_id')===ORG?{status:200,body:{items:[],next_cursor:null}}
   :key===`GET ${api}/identity/v1/businesses/${ORG}`?{status:200,body:directory.items[0]}
   :{status:503,body:{error:{code:'unavailable',request_id:'support-test'}}};
  await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
 });
}

/** The workshop intake menu entry, which the shell shows only once a business member's session is restored. */
async function workshopEntry(page:Page,locale:string){
 const entry=`a[href="/${locale}/business-intake"]`;
 if(page.viewportSize()!.width>850)return page.locator(`.bt-shell-rail ${entry}`);
 await page.locator('.bt-shell-topbar button[aria-haspopup="dialog"]').click();
 return page.locator(`.bt-navigation-sheet ${entry}`);
}

for(const {locale,theme} of PREFERENCES){
 const copy=COPY[locale],help=`a[href="/${locale}/help#help-support"]`;

 test(`a guest is told businesses cannot sign up here in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page);
  await page.goto(`/${locale}/business`);
  await expect(page.locator('.business-card')).toHaveCount(1);
  const main=page.locator('main');
  await expect(main.getByText(copy.joinAsk)).toBeVisible();
  await expect(main.locator(help),'no contact link beside the answer').toHaveCount(0);
 });

 test(`a dealer's team gets a workshop intake in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,dealer);
  await page.goto(`/${locale}/business-intake`);
  const main=page.locator('main');
  await expect(main.getByRole('heading',{level:2,name:copy.empty})).toBeVisible();
  await expect(main.getByText(copy.emptyBody,{exact:true})).toBeVisible();
  await expect(main.getByRole('heading',{level:2,name:copy.list})).toBeVisible();
  await expect(main,'the business and the job are chosen by name').not.toContainText(ORG);
  await expect(main.locator('input[pattern*="a-f"]'),'nobody types a reference').toHaveCount(0);
  await expect(main).not.toContainText(copy.technical);
  await expect(main).not.toContainText(copy.queue);
  await expect(await workshopEntry(page,locale)).toContainText(copy.menu);

  await page.goto(`/${locale}/business`);
  await expect(page.locator('.business-card')).toHaveCount(1);
  await expect(await workshopEntry(page,locale),'the member session is restored').toBeVisible();
  await expect(page.locator('main'),'a member is not asked to join').not.toContainText(copy.joinAsk);
 });

 test(`someone outside every business is told the intake is for business teams in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,buyer);
  await page.goto(`/${locale}/business-intake`);
  const main=page.locator('main');
  await expect(main.getByRole('heading',{level:2,name:copy.membersOnly})).toBeVisible();
  await expect(main.getByText(copy.membersOnlyBody,{exact:true})).toBeVisible();
  await expect(main.getByText(copy.joinAsk)).toBeVisible();
  await expect(main.locator(help),'no contact link beside the answer').toHaveCount(0);
  await expect(main).not.toContainText(copy.queue);
 });
}
