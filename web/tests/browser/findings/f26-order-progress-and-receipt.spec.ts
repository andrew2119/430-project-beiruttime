import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import {shot} from '../visual/shot';

/**
 * F26 and F29: each side of an order sees what is recorded, whose turn it is,
 * and only its own receipt. An unconfirmed payout never shows an amount.
 */
const NOW=new Date('2026-11-28T02:50:00Z');
const BUYER='5b0f3c1e-2a4d-4e6f-8a9b-0c1d2e3f4a5b',SELLER='6c1f3c1e-2a4d-4e6f-8a9b-0c1d2e3f4a5c',ORDER='0e7c3f5a-6b1d-4c8e-9a2f-1d3b5c7e9f01',LISTING='9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const api='/api/web/v1';
const person=(id:string,role:string)=>({access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id,email:'person@example.test',display_name:'Test Person'},principal:{actor:{subject_id:id,session_id:'session-1',organization_id:null},roles:[role],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:`fingerprint-${role}`});
const order={id:ORDER,watch_id:'watch-1',listing_id:LISTING,quote_id:'quote-1',is_demo:true,buyer_id:BUYER,seller_id:SELLER,organization_id:null,state:'paid_held',revision:5,currency:'USD',total_minor:1236000,deadline:null,payment_authority:false};
const watch={id:LISTING,revision:1,title:'Grand Seiko Spring Drive',brand:'Grand Seiko',model:'Spring Drive Chronograph GMT Limited Edition',location:'Beirut',price:{amount:'12000.00',currency:'USD'},photos:[]};
const shared={order_id:ORDER,listing_id:LISTING,simulated:true,waiting_on:null,next_step:'not_recorded',money_status:'none',milestones:[{kind:'reserved',at:'2026-11-27T09:00:00Z'},{kind:'payment_opened',at:'2026-11-27T09:05:00Z'},{kind:'paid',at:'2026-11-27T10:00:00Z'}]};
const paid={paid_at:'2026-11-27T10:00:00Z',price_minor:1200000};
const bought={...shared,role:'buyer',receipt:{...paid,refunded_minor:0,buyer_fee_minor:36000,shipping_minor:0,tax_minor:0,total_minor:1236000,net_minor:1236000}};
const sold={...shared,role:'seller',receipt:{...paid,commission_minor:null,net_minor:null}};

async function serve(page:Page,who:unknown,record:unknown,status=200){
 await page.clock.setFixedTime(NOW);
 const answers:Record<string,{status?:number;body:unknown}>={
  [`POST ${api}/identity/v1/accounts/refresh`]:{body:who},
  [`GET ${api}/orders/v1/orders`]:{body:{items:[order]}},
  [`GET ${api}/orders/v1/orders/${ORDER}/record`]:{status,body:record},
  [`GET ${api}/catalog/v1/discovery/watches/${LISTING}`]:{body:watch},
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
  test('a buyer goes from the list to the progress and exact receipt',async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   await serve(page,person(BUYER,'buyer'),bought);
   await page.goto(`/${locale}/orders`);
   const open=page.locator(`main a[href="/${locale}/orders/${ORDER}"]`);
   await expect(open).toBeVisible();
   await expect(page.getByRole('heading',{name:/Spring Drive/})).toBeVisible();
   // The button covers no name, status or price.
   expect(await page.locator('.orders-row').first().evaluate(card=>{
    const action=card.querySelector(':scope > a')!.getBoundingClientRect();
    return [...card.querySelectorAll('h2,.bt-badge,p')].every(part=>{
     const box=part.getBoundingClientRect();
     return box.right<=action.left+.5||box.left>=action.right-.5||box.bottom<=action.top+.5||box.top>=action.bottom-.5;
    });
   }),'the button covers nothing').toBe(true);
   await picture(page,name('orders'));
   await open.click();
   await expect(page.getByRole('heading',{name:/Spring Drive/})).toBeVisible();
   await expect(page.locator('.orders-lines time')).toHaveCount(4);
   await expect(page.locator('.orders-receipt dd.bt-number')).toHaveCount(7);
   const fee=page.locator('.orders-receipt .orders-line').filter({hasText:locale==='ar'?'رسوم المشتري':'Buyer fee'});
   await expect(fee).toContainText(locale==='ar'?'٣٦٠٫٠٠':'360.00');
   await picture(page,name('buyer-order'));
  });
  test('a seller sees no fee or payout before they are recorded',async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   await serve(page,person(SELLER,'private_seller'),sold);
   await page.goto(`/${locale}/orders/${ORDER}`);
   await expect(page.locator('.orders-receipt dd.bt-number')).toHaveCount(1);
   await expect(page.getByText(locale==='ar'?'لم يُسجّل بعد':'Not recorded yet',{exact:true})).toHaveCount(2);
   await picture(page,name('seller-order'));
  });
 });
}

const delivered={next_step:'delivery_done',milestones:[...shared.milestones,{kind:'handed_to_buyer',at:'2026-11-27T12:00:00Z'},{kind:'buyer_received',at:'2026-11-27T13:00:00Z'},{kind:'return_requested',at:'2026-11-27T14:00:00Z'},{kind:'return_declined',at:'2026-11-27T15:00:00Z'}]};
for(const [who,record] of [[person(BUYER,'buyer'),bought],[person(SELLER,'private_seller'),sold]] as const){
 test(`the ${record.role} sees the delivery and return steps with their times`,async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await serve(page,who,{...record,...delivered});
  await page.goto(`/en/orders/${ORDER}`);
  await expect(page.getByText('The buyer confirmed receipt of the watch.')).toBeVisible();
  for(const [step,at] of [['Handed to the buyer','2026-11-27T12:00:00Z'],['Buyer confirmed receipt','2026-11-27T13:00:00Z'],['Return requested','2026-11-27T14:00:00Z'],['Return declined','2026-11-27T15:00:00Z']]){
   const time=page.locator('li.orders-line').filter({hasText:step}).locator('time');
   await expect(time).toHaveAttribute('datetime',at);
   await expect(time).toContainText('Beirut');
  }
  await expect(page.getByText(/No delivery step is recorded|Waiting for/)).toHaveCount(0);
  await picture(page,`${record.role}-delivery-390`);
 });
}

test('a refused order offers the way back and nothing to retry',async({page})=>{
 await serve(page,person(BUYER,'buyer'),{error:{code:'forbidden',request_id:'support-test'}},403);
 await page.goto(`/en/orders/${ORDER}`);
 await expect(page.getByText('You cannot open this order.')).toBeVisible();
 await expect(page.getByRole('button',{name:'Try again'})).toHaveCount(0);
});
