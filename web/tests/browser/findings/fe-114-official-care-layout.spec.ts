import {expect,test,type Locator,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import en from '../../../features/service-directory/en.json';
import ar from '../../../features/service-directory/ar.json';

/*
 * Official care ran its tabs past the header card, left its note outside every
 * card, headed the list in internal words, wrapped the arrow under its button
 * and kept one tab's business open after switching to the other.
 */

const directory='/api/web/v1/service-operations/v1/directory/businesses',official='/api/web/v1/identity/v2/businesses';
const DEALER='6c1e4d2f-3b5a-4c7d-9e8f-1a2b3c4d5e6f';
const listed={organization_id:DEALER,revision:1,display_name:'Atelier Cedar',kind:'dealer',sample:false,capabilities:['maintenance'],contact:'+961 1 000 000',visit_en:'By appointment',visit_ar:'بموعد مسبق',scope_en:'Servicing for mechanical watches',scope_ar:'صيانة الساعات الميكانيكية'};

/** One dealer offers servicing, the official list names nobody else, and every other request is an outage. */
async function serve(page:Page){
 await page.route('**/api/**',async route=>{
  const url=new URL(route.request().url()),path=url.pathname,servicing=url.searchParams.get('purpose')==='servicing';
  const answer=path===directory?{status:200,body:{items:servicing?[listed]:[],total:servicing?1:0,next_after:null}}
   :path===`${directory}/${DEALER}`?{status:200,body:listed}
   :path===official?{status:200,body:{items:[],total:0,page:1,page_size:25}}
   :path.endsWith('/accounts/refresh')?{status:401,body:{error:{code:'unauthorized',request_id:'support-test'}}}
   :{status:503,body:{error:{code:'unavailable',request_id:'support-test'}}};
  await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
 });
}

async function box(locator:Locator){
 const found=await locator.boundingBox();
 expect(found).not.toBeNull();
 return found!;
}

const HEADING={en:'1 business offers servicing',ar:'مؤسسة واحدة تقدّم صيانة الساعات'} as const;
const SCREENS=[{width:1440,height:900},{width:390,height:844}] as const;

for(const viewport of SCREENS)for(const {locale,theme} of PREFERENCES)test.describe(`${viewport.width} wide in ${locale} ${theme}`,()=>{
 test.use({viewport});
 const t=locale==='ar'?ar:en;

 test(`the tabs and the note stay inside the header card in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page);
  await page.goto(`/${locale}/services?purpose=servicing`);
  const header=page.locator('main header.hx-head');
  const card=await box(header);
  for(const part of [header.getByRole('radiogroup'),header.getByText(t.notice,{exact:true})]){
   await expect(part).toBeVisible();
   const inner=await box(part);
   expect(inner.x,'starts inside the card').toBeGreaterThanOrEqual(card.x+8);
   expect(inner.x+inner.width,'ends inside the card').toBeLessThanOrEqual(card.x+card.width-8);
   expect(inner.y+inner.height,'sits above the card edge').toBeLessThanOrEqual(card.y+card.height-8);
  }
  await expect(page.locator('main').getByText(HEADING[locale],{exact:true})).toBeVisible();
  const open=page.getByRole('button',{name:`${t.details}: ${listed.display_name}`});
  const button=await box(open),arrow=await box(open.locator('svg.direction-arrow'));
  expect(Math.abs(arrow.y+arrow.height/2-(button.y+button.height/2)),'the arrow shares the button line').toBeLessThan(4);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'nothing runs off the side').toBe(true);
 });

 test(`changing the tab closes the business opened on the other one in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page);
  await page.goto(`/${locale}/services?purpose=servicing`);
  const scope=locale==='ar'?listed.scope_ar:listed.scope_en,detail=page.locator('.directory-detail');
  await page.getByRole('button',{name:`${t.details}: ${listed.display_name}`}).click();
  await expect(detail).toContainText(scope);
  await page.getByRole('radio',{name:t.customization,exact:true}).click();
  await expect(page).toHaveURL(/purpose=customization/);
  await expect(page).not.toHaveURL(/business=/);
  await expect(detail).not.toContainText(scope);
 });
});
