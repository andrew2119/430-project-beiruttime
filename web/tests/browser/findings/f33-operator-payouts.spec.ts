import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import {OPERATOR} from '../fixtures/operations';
import {shot} from '../visual/shot';

/**
 * F33: the operator desk lists the shop payouts this operator may release, with the
 * shop, sale, amount and buyer's window, and says every refusal in plain words.
 */
const NOW=new Date('2026-11-30T10:00:00Z');
const api='/api/web/v1';
const order=(row:number)=>`0e7c3f5a-6b1d-4c8e-9a2f-1d3b5c7e9f0${row}`;
const snapshot=(row:number)=>({subject_id:order(row),watch_id:`9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6${row}`,revision:3,organization_id:'6c1f3c1e-2a4d-4e6f-8a9b-0c1d2e3f4a5c',
 currency:'USD',principal_minor:1200000,business_fee_minor:60000,quote_id:`quote-${row}`,quote_revision:1,policy_revision:1,recipient_id:'payout-account-1',recipient_revision:1});
const item=(row:number,shop:string|null,missing:string[],closes_at:string|null)=>({order_id:order(row),shop_name:shop,state:'ready',preview:{snapshot:snapshot(row),missing,closes_at}});
const items=[
 item(1,'Hamra Watch House',[],'2026-11-28T09:00:00Z'),
 item(2,'Maison des Montres de Beyrouth et du Mont-Liban',['window_open'],'2026-12-04T09:00:00Z'),
 item(3,'Achrafieh Time',['recipient_unverified','hold_active'],'2026-11-20T09:00:00Z'),
 {order_id:order(4),shop_name:null,state:'unavailable',preview:null},
];
async function serve(page:Page,release:{status:number;body:unknown}){
 await page.clock.setFixedTime(NOW);
 const answers:Record<string,{status?:number;body:unknown}>={
  [`POST ${api}/identity/v1/accounts/refresh`]:{body:OPERATOR},
  [`GET ${api}/orders/v1/releases/assigned`]:{body:{items}},
  [`POST ${api}/orders/v1/releases`]:release,
 };
 await page.route('**/api/**',async route=>{
  const answer=answers[`${route.request().method()} ${new URL(route.request().url()).pathname}`]??{status:503,body:{error:{code:'unavailable',request_id:'support-test'}}};
  await route.fulfill({status:answer.status??200,contentType:'application/json',body:JSON.stringify(answer.body)});
 });
}
async function picture(page:Page,name:string){
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'nothing runs off the side').toBe(true);
 await shot(page,name,{fullPage:true});
}

for(const viewport of [{width:1440,height:900},{width:390,height:844}])for(const {locale,theme} of PREFERENCES){
 test.describe(`${viewport.width} ${locale} ${theme}`,()=>{
  test.use({viewport});
  const name=(part:string)=>`${part}-${viewport.width}-${locale}-${theme}`;
  const ar=locale==='ar';
  const release=(page:Page)=>page.getByRole('button',{name:ar?'تحويل الدفعة':'Release payout'});
  test('an operator sees each shop payout and why any cannot be released',async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   await serve(page,{status:200,body:{state:'paid_out',missing:[],net_minor:1140000}});
   await page.goto(`/${locale}/operations/payouts`);
   await expect(page.locator('.payouts-card')).toHaveCount(4);
   await expect(page.getByRole('heading',{name:'Hamra Watch House'})).toBeVisible();
   await expect(release(page)).toHaveCount(1);
   await expect(page.getByText(ar?'مهلة المشتري البالغة ٧ أيام ما زالت مفتوحة.':'The buyer’s 7-day window is still open.')).toBeVisible();
   await expect(page.getByText(ar?'لم يحفظ المتجر حساب دفعات بعد.':'The shop has no payout account saved yet.',{exact:false})).toBeVisible();
   await expect(page.getByText(ar?'تعذّرت قراءة سجلات عملية البيع هذه الآن.':'This sale’s records could not be read right now.',{exact:false})).toBeVisible();
   for(const label of await page.locator('.payouts-card .bt-badge-label').all())expect(await label.evaluate(node=>node.scrollWidth<=node.clientWidth),'the status reads whole').toBe(true);
   await picture(page,name('operator-payouts'));
  });
  test('a release says what it paid',async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   await serve(page,{status:200,body:{state:'paid_out',missing:[],net_minor:1140000}});
   await page.goto(`/${locale}/operations/payouts`);
   await release(page).click();
   await expect(page.getByText(ar?'إلى حساب دفعات المتجر':'to the shop’s payout account',{exact:false})).toBeVisible();
   await expect(release(page)).toHaveCount(0);
   await picture(page,name('operator-payouts-released'));
  });
  test('a refused release says the sale is not assigned to this operator',async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   await serve(page,{status:403,body:{error:{code:'release_denied',request_id:'support-test'}}});
   await page.goto(`/${locale}/operations/payouts`);
   await release(page).click();
   await expect(page.getByText(ar?'ليست مسندة إليك':'is not assigned to you',{exact:false})).toBeVisible();
   await expect(release(page)).toHaveCount(0);
   await picture(page,name('operator-payouts-refused'));
  });
 });
}
