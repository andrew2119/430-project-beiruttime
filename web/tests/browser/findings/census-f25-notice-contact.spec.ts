import {expect,test,type Page,type Request,type TestInfo} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * Census F25, Checkout: while the payment notice has not reached a verified
 * contact, the reservation page says a verified contact is needed and links to
 * contact details, also while support holds the reservation. A notified
 * reservation that cannot be paid keeps its own sentence.
 */

const NOW=new Date('2026-11-28T02:50:00Z');
const at=(hours:number)=>new Date(NOW.getTime()+hours*3_600_000).toISOString();
const BUYER='5b0f3c1e-2a4d-4e6f-8a9b-0c1d2e3f4a5b',ORDER='0e7c3f5a-6b1d-4c8e-9a2f-1d3b5c7e9f01',LISTING='9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',WATCH='1f2e3d4c-5b6a-4978-8a6b-5c4d3e2f1a0b';
const api='/api/web/v1',orders=`${api}/orders/v1`;
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const order={id:ORDER,watch_id:WATCH,listing_id:LISTING,quote_id:'quote-1',is_demo:true,buyer_id:BUYER,seller_id:'seller-1',organization_id:null,state:'awaiting_payment',revision:3,currency:'USD',total_minor:22660,deadline:at(48),notified_at:NOW.toISOString(),initiation_extended_until:null,payment_method:'card',payment_authority:false};
const watch={id:LISTING,revision:1,title:'Seiko 5 Automatic',brand:'Seiko',model:'5 Automatic',location:'Beirut',price:{amount:'220.00',currency:'USD'},sale_mode:'fixed',sale_state:'reserved',thumbnail:{id:'photo-1',url:'/demo/watches/seiko-5.jpg',alt:'Seiko 5 Automatic from the front'},published_at:'2026-11-01T00:00:00Z',ends_at:null,demo:true,description:'',condition:'',included_items:[],modified:false,modified_parts:[],photos:[]};
const quote={id:'quote-1',revision:1,subject_id:LISTING,subject_revision:1,purpose:'purchase',currency:'USD',price_minor:22000,buyer_fee_minor:660,shipping_minor:0,tax_minor:0,payable_minor:22660,sample:false,source:'listing',source_verified:true,schedule_id:'usd-v2',expires_at:null,reviewed_at:NOW.toISOString(),owner_id:BUYER};
const checkout=(attempts:unknown[])=>({financial_readiness:{schema_version:3,order_id:ORDER,revision:3,state:'unpaid',held_minor:0,reserved_minor:0,movement_status:'none',currency:'USD',simulated:true,payment_authority:false},order:{id:ORDER,revision:3,state:'awaiting_payment',order_kind:'sale',currency:'USD',total_minor:22660,deadline:order.deadline,notified_at:order.notified_at,initiation_extended_until:null,payment_method:'card'},pricing_commit_state:'acknowledged',method_deadlines:{card:at(24),whish:at(48),omt:at(48)},quote,attempts,simulated:true,payable:true,requires_current_quote:false,server_time:NOW.toISOString()});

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

/** A reference of any kind must never reach the screen. */
const REFERENCE=/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
/** One picture at the width under review, with nothing wider than the screen. */
async function picture(page:Page,info:TestInfo,name:string){
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  expect(await page.locator('main').innerText(),'no reference is shown').not.toMatch(REFERENCE);
  await page.screenshot({path:info.outputPath(`${name}.png`),fullPage:true,animations:'disabled'});
}
const WIDTHS=[1440,390] as const;
const size=(width:number)=>({width,height:width===390?844:900});

const unnotified={state:'awaiting_notification',deadline:null,notified_at:null,payment_method:null};
const waiting={...checkout([]),payable:false,method_deadlines:{card:null,whish:null,omt:null},order:{...checkout([]).order,...unnotified}};
const held={...checkout([]),payable:false};
const answers=(record:unknown,context:unknown):Answers=>({
  [`GET ${orders}/orders/${ORDER}`]:()=>({body:{order:record,history:[{action:'reserve',reason:'',revision:1,occurred_at:NOW.toISOString()}]}}),
  [`GET ${orders}/orders/${ORDER}/checkout`]:()=>({body:context}),
  [`GET ${orders}/orders`]:()=>({body:{items:[record]}}),
  [`GET ${api}/catalog/v1/discovery/watches/${LISTING}`]:()=>({body:watch}),
});

const words={
  en:{starts:'Your time to pay is counted from the payment notice in your inbox.',needs:'To pay, you need a verified contact: an email or phone that your payment notice can reach.',link:'Open my contact details',refused:'This reservation cannot be paid right now.',hold:'Support needs to check this reservation before you can pay. Nothing was charged.'},
  ar:{starts:'تُحتسب مهلة الدفع من وقت وصول إشعار الدفع إلى صندوق رسائلك.',needs:'للدفع تحتاج إلى جهة اتصال موثّقة: بريد إلكتروني أو هاتف يصل إليه إشعار الدفع.',link:'فتح بيانات الاتصال الخاصة بي',refused:'لا يمكن دفع هذا الحجز الآن.',hold:'يحتاج الدعم إلى مراجعة هذا الحجز قبل أن تدفع. لم يُخصم أي مبلغ.'},
} as const;

for(const {locale,theme} of PREFERENCES)for(const width of WIDTHS){
  const w=words[locale],tag=`${locale}-${theme}-${width}`;
  test(`a reservation awaiting its notice asks for a verified contact in ${locale} ${theme} at ${width}`,async({page,context,baseURL},info)=>{
    await page.setViewportSize(size(width));
    await chooseTheme(context,baseURL!,theme);
    await serve(page,answers({...order,...unnotified},waiting));
    await page.goto(`/${locale}/checkout/${ORDER}`);
    const card=page.locator('.checkout-payment');
    await expect(card.getByText(w.needs,{exact:true})).toBeVisible();
    await expect(page.getByText(w.starts,{exact:true})).toBeVisible();
    await expect(card.getByText(w.refused,{exact:true})).toHaveCount(0);
    await expect(card.locator('.checkout-pay')).toHaveCount(0);
    const link=card.getByRole('link',{name:w.link,exact:true});
    await expect(link).toHaveAttribute('href',`/${locale}/account#contact-details`);
    // The title keeps its own line: header actions never squeeze it into a tall column on a phone.
    const heading=page.getByRole('heading',{level:1});
    await expect(heading).toContainText('Seiko 5 Automatic');
    expect((await heading.boundingBox())!.height).toBeLessThanOrEqual(90);
    await picture(page,info,`census-f25-notice-contact-${tag}`);
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/${locale}/account#contact-details$`));
    await expect(page.locator('#contact-details')).toBeVisible();
  });

  test(`a held reservation still awaiting its notice also asks for a verified contact in ${locale} ${theme} at ${width}`,async({page,context,baseURL})=>{
    await page.setViewportSize(size(width));
    await chooseTheme(context,baseURL!,theme);
    await serve(page,answers({...order,...unnotified},{...waiting,pricing_commit_state:'reconciliation'}));
    await page.goto(`/${locale}/checkout/${ORDER}`);
    const card=page.locator('.checkout-payment');
    await expect(card.getByText(w.hold,{exact:true})).toBeVisible();
    await expect(card.getByText(w.needs,{exact:true})).toBeVisible();
    await expect(card.getByRole('link',{name:w.link,exact:true})).toHaveAttribute('href',`/${locale}/account#contact-details`);
  });

  test(`a notified reservation that cannot be paid keeps its own sentence in ${locale} ${theme} at ${width}`,async({page,context,baseURL})=>{
    await page.setViewportSize(size(width));
    await chooseTheme(context,baseURL!,theme);
    await serve(page,answers(order,held));
    await page.goto(`/${locale}/checkout/${ORDER}`);
    const card=page.locator('.checkout-payment');
    await expect(card.getByText(w.refused,{exact:true})).toBeVisible();
    await expect(card.getByText(w.needs,{exact:true})).toHaveCount(0);
    await expect(card.getByRole('link',{name:w.link,exact:true})).toHaveCount(0);
  });
}
