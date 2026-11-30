import {expect,test,type Page,type Request,type TestInfo} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * Buy Now, the faults a signed demo walk found:
 * the pay page said it was still confirming a reservation that could be paid,
 * the list called the hold a payment deadline, a watch that had left the
 * listings was a bare "Watch", and a long watch name ran off a phone screen.
 */

const NOW=new Date('2026-11-28T02:50:00Z');
const at=(hours:number)=>new Date(NOW.getTime()+hours*3_600_000).toISOString();
const BUYER='5b0f3c1e-2a4d-4e6f-8a9b-0c1d2e3f4a5b',ORDER='0e7c3f5a-6b1d-4c8e-9a2f-1d3b5c7e9f01',LISTING='9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',WATCH='1f2e3d4c-5b6a-4978-8a6b-5c4d3e2f1a0b';
const OLD_ORDER='0e7c3f5a-6b1d-4c8e-9a2f-1d3b5c7e9f02',GONE='9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6e';
const MODEL='Eco-Drive Radio Controlled Perpetual Chronograph';
const api='/api/web/v1',orders=`${api}/orders/v1`;
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const order={id:ORDER,watch_id:WATCH,listing_id:LISTING,quote_id:'quote-1',is_demo:true,buyer_id:BUYER,seller_id:'seller-1',organization_id:null,state:'awaiting_payment',revision:3,currency:'USD',total_minor:22660,deadline:at(48),notified_at:NOW.toISOString(),initiation_extended_until:null,payment_method:'card',payment_authority:false};
const watch={id:LISTING,revision:1,title:`Citizen ${MODEL}`,brand:'Citizen',model:MODEL,location:'Beirut',price:{amount:'220.00',currency:'USD'},sale_mode:'fixed',sale_state:'reserved',thumbnail:{id:'photo-1',url:'/demo/watches/seiko-5.jpg',alt:'The watch from the front'},published_at:'2026-11-01T00:00:00Z',ends_at:null,demo:true,description:'',condition:'',included_items:[],modified:false,modified_parts:[],photos:[]};
const quote={id:'quote-1',revision:1,subject_id:LISTING,subject_revision:1,purpose:'purchase',currency:'USD',price_minor:22000,buyer_fee_minor:660,shipping_minor:0,tax_minor:0,payable_minor:22660,sample:false,source:'listing',source_verified:true,schedule_id:'usd-v2',expires_at:null,reviewed_at:NOW.toISOString(),owner_id:BUYER};
// The price is still being confirmed behind the scenes, which never stops a payment.
const checkout={financial_readiness:{schema_version:3,order_id:ORDER,revision:3,state:'unpaid',held_minor:0,reserved_minor:0,movement_status:'none',currency:'USD',simulated:true,payment_authority:false},order:{id:ORDER,revision:3,state:'awaiting_payment',order_kind:'sale',currency:'USD',total_minor:22660,deadline:order.deadline,notified_at:order.notified_at,initiation_extended_until:null,payment_method:'card'},pricing_commit_state:'pending',method_deadlines:{card:at(24),whish:at(48),omt:at(48)},quote,attempts:[],simulated:true,payable:true,requires_current_quote:false,server_time:NOW.toISOString()};
const reservation=(id:string,listing:string,total:number)=>({reservation_id:id,listing_id:listing,buyer_id:BUYER,state:'awaiting_payment',total_minor:total,currency:'USD',revision:3,expires_at:at(48),is_demo:true});

type Answer={status?:number;body?:unknown};
type Answers=Record<string,(request:Request)=>Answer>;
/** Signs the buyer in and answers the page's own requests; anything else is an outage. */
async function serve(page:Page,answers:Answers){
  await page.clock.setFixedTime(NOW);
  await page.route('**/api/**',async route=>{
    const request=route.request(),key=`${request.method()} ${new URL(request.url()).pathname}`;
    const answer=key===`POST ${api}/identity/v1/accounts/refresh`?{body:session}:answers[key]?.(request)??{status:503,body:{error:{code:'unavailable',request_id:'support-test'}}};
    await route.fulfill({status:answer.status??200,contentType:'application/json',body:JSON.stringify(answer.body)});
  });
}
const base:Answers={
  [`GET ${orders}/orders`]:()=>({body:{items:[order]}}),
  [`GET ${orders}/orders/${ORDER}`]:()=>({body:{order,history:[]}}),
  [`GET ${orders}/orders/${ORDER}/checkout`]:()=>({body:checkout}),
  [`GET ${orders}/me/reservations`]:()=>({body:{items:[reservation(ORDER,LISTING,22660),reservation(OLD_ORDER,GONE,9500)],next_cursor:null}}),
  [`GET ${api}/catalog/v1/discovery/watches/${LISTING}`]:()=>({body:watch}),
  [`GET ${api}/catalog/v1/discovery/watches/${GONE}`]:()=>({status:404,body:{error:{code:'listing_unavailable',request_id:'support-test'}}}),
};

/** One picture at the width under review, with nothing wider than the screen. */
async function picture(page:Page,info:TestInfo,name:string){
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.screenshot({path:info.outputPath(`${name}.png`),fullPage:true,animations:'disabled'});
}

const words={
  en:{title:`Your reservation: Citizen ${MODEL}`,confirming:/still confirming/,pay:'Pay 226.60 USD (simulated)',held:'Held until Mon 30 Nov, 4:50 AM (Beirut)',unlisted:'Watch no longer listed'},
  ar:{title:`حجزك: Citizen ${MODEL}`,confirming:/ما زلنا نؤكد/,pay:'ادفع ٢٢٦٫٦٠ دولار أمريكي (تجريبي)',held:'محجوزة حتى الاثنين ٣٠ نوفمبر، ٤:٥٠ ص (بيروت)',unlisted:'الساعة لم تعد معروضة'},
} as const;

for(const {locale,theme} of PREFERENCES)for(const width of [1440,390] as const){
  const w=words[locale],tag=`${locale}-${theme}-${width}`;
  test.describe(`${locale} ${theme} at ${width}`,()=>{
    test.use({viewport:{width,height:900}});
    test.beforeEach(async({context,baseURL})=>{await chooseTheme(context,baseURL!,theme);});

    test('a payable reservation shows its whole name and no confirming note',async({page},info)=>{
      await serve(page,base);
      await page.goto(`/${locale}/checkout/${ORDER}`);
      const heading=page.getByRole('heading',{level:1});
      await expect(heading).toHaveText(w.title);
      await expect(page.locator('.checkout-payment').getByRole('button',{name:w.pay,exact:true})).toBeEnabled();
      await expect(page.getByText(w.confirming)).toHaveCount(0);
      await expect.poll(()=>heading.evaluate(node=>node.scrollWidth-node.clientWidth),'the title is not cut off').toBeLessThanOrEqual(1);
      await picture(page,info,`census-f23-order-long-name-${tag}`);
    });

    test('the list says how long each watch is held and names a delisted one',async({page},info)=>{
      await serve(page,base);
      await page.goto(`/${locale}/checkout`);
      const rows=page.locator('.checkout-reservation');
      await expect(rows).toHaveCount(2);
      await expect(rows.first().getByText(w.held,{exact:true})).toBeVisible();
      await expect(rows.last().getByRole('heading',{name:w.unlisted,exact:true})).toBeVisible();
      await picture(page,info,`census-f23-reservations-${tag}`);
    });
  });
}
