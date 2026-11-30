import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import {shot} from '../visual/shot';

/**
 * F29 and F34: receipts and refunds show only recorded facts.
 */
const NOW=new Date('2026-11-30T10:00:00Z');
const BUYER='5b0f3c1e-2a4d-4e6f-8a9b-0c1d2e3f4a5b',ORDER='0e7c3f5a-6b1d-4c8e-9a2f-1d3b5c7e9f01',LISTING='9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const api='/api/web/v1';
const person=(id:string,role:string)=>({access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id,email:'person@example.test',display_name:'Test Person'},principal:{actor:{subject_id:id,session_id:'session-1',organization_id:null},roles:[role],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:`fingerprint-${role}`});
const watch={id:LISTING,revision:1,title:'Grand Seiko Spring Drive',brand:'Grand Seiko',model:'Spring Drive Chronograph GMT Limited Edition',location:'Beirut',price:{amount:'12000.00',currency:'USD'},photos:[]};
const refunds=[
 {refund_id:'refund-1',order_id:ORDER,listing_id:LISTING,state:'confirmed',amount_minor:1200000,recorded_at:'2026-11-29T09:00:00Z'},
 {refund_id:'refund-2',order_id:ORDER,listing_id:LISTING,state:'review',amount_minor:null,recorded_at:'2026-11-28T09:00:00Z'},
];
async function serve(page:Page,who:unknown,more:Record<string,{status?:number;body:unknown}>={}){
 await page.clock.setFixedTime(NOW);
 const answers:Record<string,{status?:number;body:unknown}>={
  [`POST ${api}/identity/v1/accounts/refresh`]:{body:who},
  [`GET ${api}/orders/v1/receipts`]:{body:{simulated:true,items:[{order_id:ORDER,listing_id:LISTING,buying:true,total_minor:1236000,paid_at:'2026-11-29T09:00:00Z'}]}},
  [`GET ${api}/orders/v1/refunds`]:{body:{simulated:true,items:refunds}},
  [`GET ${api}/catalog/v1/discovery/watches/${LISTING}`]:{body:watch},
  ...more,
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
  const heading=(page:Page)=>page.getByRole('heading',{name:/Spring Drive/}).first();
  test('a buyer reaches receipts and refunds',async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   await serve(page,person(BUYER,'buyer'));
   await page.goto(`/${locale}/receipts`);
   await expect(heading(page)).toBeVisible();
   await expect(page.locator(`main a[href="/${locale}/orders/${ORDER}"]`)).toBeVisible();
   await picture(page,name('receipts'));
   await page.goto(`/${locale}/refunds`);
   await expect(heading(page)).toBeVisible();
   await expect(page.locator('.orders-row')).toHaveCount(2);
   await expect(page.locator('.orders-row .bt-number')).toHaveText([locale==='ar'?/١٢.?٠٠٠/:/12,000/]);
   await expect(page.getByText(locale==='ar'?'قيد التحقق':'Being checked',{exact:true})).toHaveCount(1);
   await picture(page,name('refunds'));
  });
 });
}
