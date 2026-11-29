import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * FE-15: the official businesses page reads as a plain directory to the public.
 * Each card shows its kind, its name and what it offers, and nothing internal:
 * no sample chip, no onboarding wording, no record reference, no paging on a
 * one-page list and no operator-only onboarding box.
 */

const api='/api/web/v1';
const BRAND='3d2c1b0a-9f8e-4d7c-8b6a-5f4e3d2c1b0a',DEALER='8e7f6a5b-4c3d-4e2f-9a1b-0c9d8e7f6a5b';
const business=(id:string,public_name:string,kind:'brand'|'dealer',capabilities:string[])=>({id,public_name,kind,capabilities,state:'active',revision:2,sample:true,platform_onboarded:true,authenticated_business:true,independent_watch_authentication_required:false});
const directory={items:[business(BRAND,'Sample Brand','brand',['sales','customization']),business(DEALER,'Sample Dealer','dealer',['sales','servicing'])],page:1,page_size:25,total:2};

const COPY={
 en:{intro:'Official businesses are the brands and dealers that Beirut Time has onboarded.',brand:'Official brand',dealer:'Dealer',brandOffers:['Watch sales','Brand customization'],dealerOffers:['Watch sales','Watch servicing'],hidden:['Sample business','Platform-onboarded','Record reference','Record official onboarding','Only an authorized operator','Previous page','Next page','Total records']},
 ar:{intro:'الأنشطة التجارية الرسمية هي العلامات التجارية والتجار الذين ضمّتهم بيروت تايم.',brand:'علامة تجارية رسمية',dealer:'تاجر',brandOffers:['بيع الساعات','تخصيص من العلامة'],dealerOffers:['بيع الساعات','صيانة الساعات'],hidden:['نشاط تجاري تجريبي','معتمد على المنصة','مرجع السجل','تسجيل اعتماد رسمي','المشغّل المخوّل فقط','الصفحة السابقة','الصفحة التالية','إجمالي السجلات']},
} as const;

/** A guest: the session refresh is refused and only the public list answers; anything else is an outage. */
async function serveGuest(page:Page){
 await page.route('**/api/**',async route=>{
  const request=route.request(),url=new URL(request.url()),key=`${request.method()} ${url.pathname}`;
  const answer=key===`POST ${api}/identity/v1/accounts/refresh`?{status:401,body:{error:{code:'unauthorized',request_id:'support-test'}}}
   :key===`GET ${api}/identity/v2/businesses`?{status:200,body:directory}
   :{status:503,body:{error:{code:'unavailable',request_id:'support-test'}}};
  await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
 });
}

for(const {locale,theme} of PREFERENCES){
 test(`the public sees plain business cards in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serveGuest(page);
  await page.goto(`/${locale}/business`);
  const copy=COPY[locale];
  await expect(page.getByText(copy.intro,{exact:true})).toBeVisible();
  const cards=page.locator('.business-card');
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0).getByRole('heading',{level:2})).toHaveText('Sample Brand');
  await expect(cards.nth(1).getByRole('heading',{level:2})).toHaveText('Sample Dealer');
  await expect(cards.nth(0).locator('.business-eyebrow')).toHaveText(copy.brand);
  await expect(cards.nth(1).locator('.business-eyebrow')).toHaveText(copy.dealer);
  // Each card lists exactly its own offerings, in order.
  await expect(cards.nth(0).locator('li')).toHaveText(copy.brandOffers);
  await expect(cards.nth(1).locator('li')).toHaveText(copy.dealerOffers);

  const main=page.locator('main');
  for(const text of copy.hidden)await expect(main,`no "${text}" for the public`).not.toContainText(text);
  for(const id of [BRAND,DEALER])await expect(main,'no raw record reference').not.toContainText(id);
  await expect(main.locator('form')).toHaveCount(0);
 });
}
