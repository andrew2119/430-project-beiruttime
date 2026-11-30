import {expect,test,type Page,type Request} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * FE-31: on a phone the order page is one column that fits the screen.
 * The amounts sit on the rows of their labels, the exact total sits directly
 * above the pay button, and the pay button shows its full name, in both themes
 * and both languages.
 * Staff who record the watch on arrival get the full keyboard for the date and
 * time, so the dashes, the colon and the T can be typed on a phone.
 */

test.use({viewport:{width:390,height:844},deviceScaleFactor:3,isMobile:true,hasTouch:true});

const NOW=new Date('2026-11-28T02:50:00Z');
const BUYER='5b0f3c1e-2a4d-4e6f-8a9b-0c1d2e3f4a5b',ORDER='0e7c3f5a-6b1d-4c8e-9a2f-1d3b5c7e9f01',LISTING='9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',WATCH='1f2e3d4c-5b6a-4978-8a6b-5c4d3e2f1a0b';
const api='/api/web/v1';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const STAFF='7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
const staff={access_token:'staff-token',token_type:'Bearer',expires_in:900,account:{id:STAFF,email:'staff@example.test',display_name:'Test Staff'},principal:{actor:{subject_id:STAFF,session_id:'session-2',organization_id:null},roles:['operator'],permissions:['orders.intake'],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-2'};
const order={id:ORDER,watch_id:WATCH,listing_id:LISTING,quote_id:'quote-1',is_demo:true,buyer_id:BUYER,seller_id:'seller-1',organization_id:null,state:'awaiting_payment',revision:3,currency:'USD',total_minor:1236000,deadline:'2026-11-30T02:50:00Z',notified_at:'2026-11-28T02:00:00Z',initiation_extended_until:null,payment_method:'card',payment_authority:false};
// A long name and a seven-digit total are the widest a real reservation gets.
const watch={id:LISTING,revision:1,title:'Grand Seiko Spring Drive Chronograph GMT Limited Edition',brand:'Grand Seiko',model:'Spring Drive Chronograph GMT Limited Edition',location:'Beirut',price:{amount:'12000.00',currency:'USD'},sale_mode:'fixed',sale_state:'reserved',thumbnail:{id:'photo-1',url:'/demo/watches/seiko-5.jpg',alt:'The watch from the front'},published_at:'2026-11-01T00:00:00Z',ends_at:null,demo:true,description:'',condition:'',included_items:[],modified:false,modified_parts:[],photos:[]};
const quote={id:'quote-1',revision:1,subject_id:LISTING,subject_revision:1,purpose:'purchase',currency:'USD',price_minor:1200000,buyer_fee_minor:36000,shipping_minor:0,tax_minor:0,payable_minor:1236000,sample:false,source:'listing',source_verified:true,schedule_id:'usd-v2',expires_at:null,reviewed_at:'2026-11-28T02:00:00Z',owner_id:BUYER};
const checkout={financial_readiness:{schema_version:3,order_id:ORDER,revision:3,state:'unpaid',held_minor:0,reserved_minor:0,movement_status:'none',currency:'USD',simulated:true,payment_authority:false},order:{id:ORDER,revision:3,state:'awaiting_payment',order_kind:'sale',currency:'USD',total_minor:1236000,deadline:order.deadline,notified_at:order.notified_at,initiation_extended_until:null,payment_method:'card'},pricing_commit_state:'acknowledged',method_deadlines:{card:'2026-11-29T02:00:00Z',whish:'2026-11-30T02:00:00Z',omt:'2026-11-30T02:00:00Z'},quote,attempts:[],simulated:true,payable:true,requires_current_quote:false,server_time:NOW.toISOString()};

type Answer={status?:number;body:unknown};
/** Signs the buyer (or the given person) in and answers the page's own requests; anything else is an outage. */
async function serve(page:Page,answers:Record<string,(request:Request)=>Answer>,who:unknown=session){
 await page.clock.setFixedTime(NOW);
 await page.route('**/api/**',async route=>{
  const request=route.request(),key=`${request.method()} ${new URL(request.url()).pathname}`;
  const answer=key===`POST ${api}/identity/v1/accounts/refresh`?{body:who}:answers[key]?.(request)??{status:503,body:{error:{code:'unavailable',request_id:'support-test'}}};
  await route.fulfill({status:answer.status??200,contentType:'application/json',body:JSON.stringify(answer.body)});
 });
}
const orderPage={
 [`GET ${api}/orders/v1/orders/${ORDER}`]:()=>({body:{order,history:[{action:'reserve',reason:'',revision:1,occurred_at:'2026-11-28T01:00:00Z'}]}}),
 [`GET ${api}/orders/v1/orders/${ORDER}/checkout`]:()=>({body:checkout}),
 [`GET ${api}/orders/v1/orders`]:()=>({body:{items:[order]}}),
 [`GET ${api}/catalog/v1/discovery/watches/${LISTING}`]:()=>({body:watch}),
};

for(const {locale,theme} of PREFERENCES){
 test(`the order page fits a phone in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,orderPage);
  await page.goto(`/${locale}/checkout/${ORDER}`);
  const pay=page.locator('.checkout-pay .bt-button').first();
  await expect(pay).toBeVisible();
  await expect(page.locator('.bt-placeholder:visible')).toHaveCount(0);

  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  const columns=await page.locator('.checkout-order > *').evaluateAll(cards=>cards.map(card=>{const box=card.getBoundingClientRect();return [Math.round(box.left),Math.round(box.width)];}));
  expect(columns.length).toBeGreaterThan(1);
  expect(new Set(columns.map(String)).size,'every card shares one column').toBe(1);

  const rows=await page.locator('.checkout-payment .checkout-line, .checkout-summary .checkout-line').evaluateAll(lines=>lines.map(line=>{
   const [label,amount]=[line.firstElementChild!,line.lastElementChild!].map(part=>part.getBoundingClientRect());
   return {text:line.textContent,same:amount.top<label.bottom&&label.top<amount.bottom};
  }));
  expect(rows.length).toBeGreaterThan(1);
  expect(rows.filter(row=>!row.same),'each amount on its label row').toEqual([]);

  const total=page.locator('.checkout-payment .checkout-lines');
  expect(await total.evaluate(list=>list.nextElementSibling?.classList.contains('checkout-pay')),'the total sits directly above the pay button').toBe(true);
  const [totalBox,payBox]=[await total.locator('[data-total]').boundingBox(),await pay.boundingBox()];
  expect(payBox!.y).toBeGreaterThanOrEqual(totalBox!.y+totalBox!.height);

  await expect(pay).toHaveText(locale==='ar'?/^ادفع ١٢٬٣٦٠٫٠٠ .+ \(تجريبي\)$/:'Pay 12,360.00 USD (simulated)');
  // The words are measured: on a touch screen the button's unseen tap area reaches past its label, so scroll widths say nothing about the name.
  expect(await pay.evaluate(button=>{
   const label=button.querySelector('.bt-button-label')!,words=document.createRange();
   words.selectNodeContents(label);
   const [text,line,box,card]=[words,label,button,button.closest('.checkout-payment')!].map(part=>part.getBoundingClientRect());
   const holds=(outer:DOMRect,inner:DOMRect)=>inner.left>=outer.left-1&&inner.right<=outer.right+1;
   return text.width>0&&holds(line,text)&&holds(box,line)&&holds(card,box);
  }),'the pay button shows its full name').toBe(true);
 });
 test(`staff can type the arrival date and time on a phone in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,orderPage,staff);
  await page.goto(`/${locale}/checkout/${ORDER}`);
  const arrival=page.locator('input[name="occurred"]');
  await expect(arrival).toBeVisible();
  expect(await arrival.getAttribute('inputmode'),'the full keyboard, not the number pad').toBeNull();
  expect(await arrival.getAttribute('type')??'text').toBe('text');
  await arrival.pressSequentially('2026-11-30T04:50');
  await expect(arrival).toHaveValue('2026-11-30T04:50');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
 });
}
