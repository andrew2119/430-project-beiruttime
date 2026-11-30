import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * With no brand offering customization, the services page counted nobody and told
 * the visitor to load more, with no button to do it. It now says that no brand
 * offers customization yet and links to the business directory.
 */

const directory='/api/web/v1/service-operations/v1/directory/businesses',official='/api/web/v1/identity/v2/businesses';
const CURSOR='6c1e4d2f-3b5a-4c7d-9e8f-1a2b3c4d5e6f';

const COPY={
 en:{unavailable:'The directory cannot verify businesses right now. No unverified entries are shown.',retry:'Try again',none:'No brand offers customization yet',link:'Open the business directory',more:'Load more businesses',anyMore:/load more/i,select:'Choose a business',count:'0 businesses offer customization'},
 ar:{unavailable:'يتعذر التحقق من المؤسسات حالياً. لا يتم عرض مؤسسات غير موثقة.',retry:'حاول مجدداً',none:'لا توجد بعد علامة تجارية تقدم التخصيص',link:'افتح دليل المؤسسات',more:'اعرض المزيد من المؤسسات',anyMore:/اعرض المزيد/,select:'اختر مؤسسة',count:'لا مؤسسات تقدّم التخصيص'},
} as const;

/** A directory with nothing to list, over one page or two, and an official list naming nobody; every other request is an outage. */
async function serve(page:Page,pages=1,officialUp=true){
 await page.route('**/api/**',async route=>{
  const url=new URL(route.request().url()),path=url.pathname;
  const next=pages>1&&!url.searchParams.has('after')?CURSOR:null;
  const answer=path===directory?{status:200,body:{items:[],total:next?21:0,next_after:next}}
   :path===official&&officialUp?{status:200,body:{items:[],total:0,page:1,page_size:25}}
   :path.endsWith('/accounts/refresh')?{status:401,body:{error:{code:'unauthorized',request_id:'support-test'}}}
   :{status:503,body:{error:{code:'unavailable',request_id:'support-test'}}};
  await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
 });
}

for(const {locale,theme} of PREFERENCES){
 const copy=COPY[locale];

 test(`an empty customization list names the next step in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page);
  await page.goto(`/${locale}/services?purpose=customization`);
  const main=page.locator('main');
  await expect(main.getByRole('heading',{level:2,name:copy.none})).toBeVisible();
  await expect(main.getByText(copy.count,{exact:true})).toBeVisible();
  await expect(main.getByRole('link',{name:copy.link,exact:true})).toHaveAttribute('href',`/${locale}/business`);
  await expect(main.getByRole('button',{name:copy.more,exact:true})).toHaveCount(0);
  await expect(main).not.toContainText(copy.anyMore);
  await expect(main.getByRole('heading',{name:copy.select,exact:true})).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'nothing runs off the side').toBe(true);
 });

 test(`loading through empty pages still ends on the same answer in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,2);
  await page.goto(`/${locale}/services?purpose=customization`);
  const main=page.locator('main');
  await main.getByRole('button',{name:copy.more,exact:true}).click();
  await expect(main.getByRole('heading',{level:2,name:copy.none})).toBeVisible();
  await expect(main.getByText(copy.count,{exact:true})).toBeVisible();
  await expect(main.getByRole('link',{name:copy.link,exact:true})).toBeVisible();
  await expect(main.getByRole('button',{name:copy.more,exact:true})).toHaveCount(0);
 });

 test(`an official list outage never claims that nobody offers customization in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,1,false);
  await page.goto(`/${locale}/services?purpose=customization`);
  const main=page.locator('main');
  await expect(main.getByText(copy.unavailable,{exact:true})).toBeVisible();
  await expect(main.getByRole('button',{name:copy.retry,exact:true})).toBeVisible();
  await expect(main.getByRole('heading',{level:2,name:copy.none})).toHaveCount(0);
  await expect(main.getByText(copy.count,{exact:true})).toHaveCount(0);
 });
}
