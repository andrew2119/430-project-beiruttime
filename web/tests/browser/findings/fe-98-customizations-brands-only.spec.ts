import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * FE-98: customer customization requests belong to brands.
 * A dealer is told plainly the page is for brands and nothing is fetched for
 * them; a brand with no requests sees its own name and one Refresh action, and a
 * link to a workspace the brand does not belong to opens its own instead.
 */

const api='/api/web/v1';
const DEALER='6c1e4d2f-3b5a-4c7d-9e8f-1a2b3c4d5e6f',DEALER_ORG='8e7f6a5b-4c3d-4e2f-9a1b-0c9d8e7f6a5b',BRAND='3d2c1b0a-9f8e-4d7c-8b6a-5f4e3d2c1b0a',BRAND_ORG='2b1a0f9e-8d7c-4b6a-9f5e-4d3c2b1a0f9e';
const person=(id:string,organization:string,role:string)=>({access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id,email:'person@example.test',display_name:'Test Person'},principal:{actor:{subject_id:id,session_id:`session-${id}`,organization_id:organization},roles:[role],permissions:[],organizations:[organization],organization_grants:[{organization_id:organization,roles:[role],permissions:[]}]},access_fingerprint:`fingerprint-${id}`});
const dealer=person(DEALER,DEALER_ORG,'dealer'),brand=person(BRAND,BRAND_ORG,'brand');
const OTHER_ORG='9c8b7a6f-5e4d-4c3b-8a2f-1e0d9c8b7a6f';

const COPY={
 en:{brandsOnly:'This page is for brands',brandsOnlyBody:"Only a brand's own team decides the customization requests sent to it.",empty:'No customer requests yet',emptyBody:'When a customer submits a customization request for Sample Brand, it appears here.',intro:'Decide only the current assessed, quoted and eligible request. An approval is not payment or permission to begin work.',refresh:'Refresh'},
 ar:{brandsOnly:'هذه الصفحة مخصّصة للعلامات التجارية',brandsOnlyBody:'يقرّر فريق العلامة التجارية وحده طلبات التخصيص المرسلة إليها.',empty:'لا توجد طلبات من العملاء بعد',emptyBody:'عندما يرسل عميل طلب تخصيص إلى Sample Brand، يظهر هنا.',intro:'اتخذ قراراً بشأن الطلب الحالي المقيّم والمسعّر والمؤهّل فقط. الموافقة ليست دفعاً أو إذناً لبدء العمل.',refresh:'تحديث'},
} as const;

/** Signs the given person in and answers the page's own requests; anything else is an outage. Returns every path and query asked for. */
async function serve(page:Page,who:unknown){
 const asked:string[]=[];
 await page.route('**/api/**',async route=>{
  const request=route.request(),url=new URL(request.url()),key=`${request.method()} ${url.pathname}`;
  asked.push(url.pathname+url.search);
  const answer=key===`POST ${api}/identity/v1/accounts/refresh`?{status:200,body:who}
   :key===`GET ${api}/identity/v1/businesses/${BRAND_ORG}`?{status:200,body:{id:BRAND_ORG,public_name:'Sample Brand',kind:'brand',capabilities:['customization'],state:'active',revision:1,sample:true,platform_onboarded:true,authenticated_business:true,independent_watch_authentication_required:false}}
   :key===`GET ${api}/catalog/v1/customization-requests`&&url.searchParams.get('organization_id')===BRAND_ORG?{status:200,body:{items:[],next_cursor:null}}
   :{status:503,body:{error:{code:'unavailable',request_id:'support-test'}}};
  await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
 });
 return asked;
}

for(const {locale,theme} of PREFERENCES){
 const copy=COPY[locale];

 test(`a dealer is told the page is for brands in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const asked=await serve(page,dealer);
  await page.goto(`/${locale}/business/customizations`);
  const main=page.locator('main');
  await expect(main.getByRole('heading',{level:2,name:copy.brandsOnly})).toBeVisible();
  await expect(main.getByText(copy.brandsOnlyBody,{exact:true})).toBeVisible();
  await expect(main.locator('.bd-org')).toHaveCount(0);
  await expect(main).not.toContainText(copy.intro);
  // The sidebar reads the dealer's own business name; the page itself reads nothing.
  const own=`${api}/identity/v1/businesses/${DEALER_ORG}`;
  expect(asked.filter(path=>path.includes('/customization-requests')||(path.startsWith(`${api}/identity/v1/businesses`)&&path!==own)),'nothing is fetched for a dealer').toEqual([]);
 });

 test(`a brand with no requests sees its own name in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,brand);
  await page.goto(`/${locale}/business/customizations`);
  const main=page.locator('main');
  await expect(main.getByRole('heading',{level:2,name:copy.empty})).toBeVisible();
  await expect(main.getByText(copy.emptyBody,{exact:true})).toHaveCount(1);
  await expect(main.getByText(copy.intro,{exact:true})).toHaveCount(1);
  await expect(main.locator('.bt-state').getByRole('button'),'one Refresh action').toHaveText([copy.refresh]);
  await expect(main.locator('.bd-org')).toHaveCount(0);
 });

 test(`a link to another workspace opens the brand's own in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const asked=await serve(page,brand);
  await page.goto(`/${locale}/business/customizations?organization_id=${OTHER_ORG}`);
  await expect(page.locator('main').getByText(copy.emptyBody,{exact:true})).toBeVisible();
  expect(asked.filter(path=>path.includes(OTHER_ORG)),'nothing is asked for a workspace the brand does not belong to').toEqual([]);
 });
}
