import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import {shot} from '../visual/shot';

/**
 * F33: payouts show only recorded facts: a fee and payout for a paid sale alone,
 * and no amount for a sale whose payment records are being checked.
 */
const NOW=new Date('2026-11-30T10:00:00Z');
const SELLER='6c1f3c1e-2a4d-4e6f-8a9b-0c1d2e3f4a5c',ORDER='0e7c3f5a-6b1d-4c8e-9a2f-1d3b5c7e9f01',LISTING='9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const api='/api/web/v1';
const person=(id:string,role:string)=>({access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id,email:'person@example.test',display_name:'Test Person'},principal:{actor:{subject_id:id,session_id:'session-1',organization_id:null},roles:[role],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:`fingerprint-${role}`});
const watch={id:LISTING,revision:1,title:'Grand Seiko Spring Drive',brand:'Grand Seiko',model:'Spring Drive Chronograph GMT Limited Edition',location:'Beirut',price:{amount:'12000.00',currency:'USD'},photos:[]};
const sale=(row:number,state:string,more:object={})=>({order_id:`${ORDER.slice(0,-1)}${row}`,listing_id:LISTING,state,price_minor:1200000,fee_minor:null,payout_minor:null,paid_at:null,closes_at:null,...more});
const payouts=[
 sale(1,'paid',{fee_minor:60000,payout_minor:1140000,paid_at:'2026-11-29T09:00:00Z'}),
 sale(2,'window_open',{closes_at:'2026-12-06T09:00:00Z'}),
 sale(3,'awaiting_receipt'),
 sale(4,'review',{price_minor:null}),
];
async function serve(page:Page,who:unknown,more:Record<string,{status?:number;body:unknown}>={}){
 await page.clock.setFixedTime(NOW);
 const answers:Record<string,{status?:number;body:unknown}>={
  [`POST ${api}/identity/v1/accounts/refresh`]:{body:who},
  [`GET ${api}/orders/v1/payouts`]:{body:{simulated:true,items:payouts}},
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
  test('a seller sees each sale with only the amounts recorded for it',async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   await serve(page,person(SELLER,'private_seller'));
   await page.goto(`/${locale}/seller/payouts`);
   await expect(page.locator('.orders-row')).toHaveCount(4);
   await expect(heading(page)).toBeVisible();
   const fee=page.locator('.orders-line').filter({hasText:locale==='ar'?'الرسوم المقتطعة':'Fee taken'});
   await expect(fee).toHaveCount(1);
   const amounts=(row:number)=>page.locator('.orders-row').nth(row).locator('.orders-line .bt-number');
   // Price, fee and payout when paid; the price alone before that; nothing during a check.
   const paid=locale==='ar'?[/١٢.?٠٠٠٫٠٠/,/٦٠٠٫٠٠/,/١١.?٤٠٠٫٠٠/]:[/12,000\.00/,/600\.00/,/11,400\.00/];
   await expect(amounts(0)).toHaveText(paid);
   for(const row of [1,2])await expect(amounts(row)).toHaveText([paid[0]]);
   await expect(amounts(3)).toHaveCount(0);
   // The button covers no name, status or amount, and every status reads whole.
   for(const row of [0,1,2,3])expect(await page.locator('.orders-row').nth(row).evaluate(card=>{
    const action=card.querySelector(':scope > a')!.getBoundingClientRect();
    return [...card.querySelectorAll('h2,.bt-badge,dt,dd')].every(part=>{
     const box=part.getBoundingClientRect();
     return box.right<=action.left+.5||box.left>=action.right-.5||box.bottom<=action.top+.5||box.top>=action.bottom-.5;
    });
   }),'the button covers nothing').toBe(true);
   for(const label of await page.locator('.orders-row .bt-badge-label').all())expect(await label.evaluate(node=>node.scrollWidth<=node.clientWidth),'the status reads whole').toBe(true);
   await picture(page,name('payouts'));
  });
 });
}
