import {expect,test,type Page,type Request,type TestInfo} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * Census F25, Checkout: a buyer pays a watch or an accepted job by simulated
 * card, Whish Money or OMT Pay, and sees a pending, declined or held result and
 * the payment received. Pictures at desktop and phone width in both languages
 * and themes.
 */

const NOW=new Date('2026-11-28T02:50:00Z');
const at=(hours:number)=>new Date(NOW.getTime()+hours*3_600_000).toISOString();
const BUYER='5b0f3c1e-2a4d-4e6f-8a9b-0c1d2e3f4a5b',ORDER='0e7c3f5a-6b1d-4c8e-9a2f-1d3b5c7e9f01',LISTING='9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',WATCH='1f2e3d4c-5b6a-4978-8a6b-5c4d3e2f1a0b';
const api='/api/web/v1',orders=`${api}/orders/v1`;
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const order={id:ORDER,watch_id:WATCH,listing_id:LISTING,quote_id:'quote-1',is_demo:true,buyer_id:BUYER,seller_id:'seller-1',organization_id:null,state:'awaiting_payment',revision:3,currency:'USD',total_minor:22660,deadline:at(48),notified_at:NOW.toISOString(),initiation_extended_until:null,payment_method:'card',payment_authority:false};
const watch={id:LISTING,revision:1,title:'Seiko 5 Automatic',brand:'Seiko',model:'5 Automatic',location:'Beirut',price:{amount:'220.00',currency:'USD'},sale_mode:'fixed',sale_state:'reserved',thumbnail:{id:'photo-1',url:'/demo/watches/seiko-5.jpg',alt:'Seiko 5 Automatic from the front'},published_at:'2026-11-01T00:00:00Z',ends_at:null,demo:true,description:'',condition:'',included_items:[],modified:false,modified_parts:[],photos:[]};
const quote={id:'quote-1',revision:1,subject_id:LISTING,subject_revision:1,purpose:'purchase',currency:'USD',price_minor:22000,buyer_fee_minor:660,shipping_minor:0,tax_minor:0,payable_minor:22660,sample:false,source:'listing',source_verified:true,schedule_id:'usd-v2',expires_at:null,reviewed_at:NOW.toISOString(),owner_id:BUYER};
const attempt={id:'attempt-1',order_id:ORDER,buyer_id:BUYER,quote_id:quote.id,quote_revision:1,route:'card',reference:'PAY-4821',currency:'USD',total_minor:22660,state:'pending',sequence:1,simulated:true};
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

const words={
  en:{demo:'This is a demo. No real money moves.',start:'Pay 226.60 USD (simulated)',started:'Payment started, not paid yet',complete:'Complete the payment (simulated)'},
  ar:{demo:'هذا عرض تجريبي. لا تُنقل أموال حقيقية.',start:'ادفع ٢٢٦٫٦٠ دولار أمريكي (تجريبي)',started:'بدأ الدفع ولم يكتمل بعد',complete:'أكمل الدفع (تجريبي)'},
} as const;
const RESULT={"en": {"pending": "Payment started, not paid yet", "declined": "Payment declined. Nothing was charged.", "held": "Payment being checked by support", "paid": "Payment received. We hold it until the sale is complete.", "jobHeld": "Payment received. We hold it until the work passes its checks and the 7-day dispute window ends.", "jobAmount": "Job price", "card": "Card", "whish": "Whish Money", "omt": "OMT Pay"}, "ar": {"pending": "بدأ الدفع ولم يكتمل بعد", "declined": "رُفض الدفع. لم يُخصم أي مبلغ.", "held": "يتحقق الدعم من الدفعة", "paid": "تم استلام الدفعة. نحتفظ بها حتى تكتمل عملية البيع.", "jobHeld": "تم استلام الدفعة. نحتفظ بها حتى يجتاز العمل فحوصه وتنتهي مهلة النزاع البالغة ٧ أيام.", "jobAmount": "سعر العمل", "card": "بطاقة", "whish": "ويش موني", "omt": "أو إم تي باي"}} as const;
const STATE={"en": {"awaiting_payment": "Awaiting payment", "payment_unknown": "Checking payment", "paid_held": "Paid"}, "ar": {"awaiting_payment": "بانتظار الدفع", "payment_unknown": "جارٍ التحقق من الدفع", "paid_held": "مدفوع"}} as const;
type Checkout=ReturnType<typeof checkout>;
/** The service keeps the order as being checked from the first attempt until the money is received. */
const after=(state:string,payable:boolean):Checkout=>{
  const base=checkout([{...attempt,state}]),paid=state==='confirmed';
  return {...base,payable,financial_readiness:{...base.financial_readiness,state:paid?'paid_held':'pending',held_minor:paid?22660:0},order:{...base.order,state:paid?'paid_held':'payment_unknown'}};
};
/** An accepted job carries its own price and no buyer fee. */
const JOB=18000;
const JOB_START={en:'Pay 180.00 USD (simulated)',ar:'ادفع ١٨٠٫٠٠ دولار أمريكي (تجريبي)'} as const;
const job=(value:Checkout):Checkout=>({...value,
  quote:{...quote,price_minor:JOB,buyer_fee_minor:0,payable_minor:JOB},
  attempts:value.attempts.map(item=>({...(item as typeof attempt),total_minor:JOB})),
  financial_readiness:{...value.financial_readiness,held_minor:value.financial_readiness.held_minor?JOB:0},
  order:{...value.order,order_kind:'service_job',total_minor:JOB}});

for(const {locale,theme} of PREFERENCES)for(const width of WIDTHS){
  const w=words[locale],r=RESULT[locale],s=STATE[locale],tag=`${locale}-${theme}-${width}`;
  test(`the methods and every payment result in ${locale} ${theme} at ${width}`,async({page,context,baseURL},info)=>{
    await page.setViewportSize(size(width));
    await chooseTheme(context,baseURL!,theme);
    let now:Checkout=checkout([]),record:unknown=order;
    const chosen:unknown[]=[],paidFor:unknown[]=[];
    await serve(page,{
      [`POST ${orders}/orders/${ORDER}/payment-method`]:request=>{
        chosen.push(request.postDataJSON());
        return {body:{id:'method-1',request_id:'request-2',status:'succeeded',resource_id:ORDER,order}};
      },
      [`POST ${orders}/orders/${ORDER}/payment-attempts`]:request=>{
        paidFor.push(request.postDataJSON());
        now=job(after('pending',false));
        return {body:{id:'start-1',request_id:'request-3',status:'succeeded',resource_id:ORDER,attempt:{...attempt,total_minor:JOB}}};
      },
      [`GET ${orders}/orders/${ORDER}`]:()=>({body:{order:record,history:[]}}),
      [`GET ${orders}/orders/${ORDER}/checkout`]:()=>({body:now}),
      [`GET ${orders}/orders`]:()=>({body:{items:[record]}}),
      [`GET ${api}/catalog/v1/discovery/watches/${LISTING}`]:()=>({body:watch}),
    });
    const card=page.locator('.checkout-payment');
    const show=async(name:string,value:Checkout,badge:string,shows:()=>Promise<void>)=>{
      now=value;
      record={...order,state:value.order.state,total_minor:value.order.total_minor};
      await page.goto(`/${locale}/checkout/${ORDER}`);
      await shows();
      await expect(page.locator('.checkout-summary').getByText(badge,{exact:true})).toBeVisible();
      await picture(page,info,`census-f25-${name}-${tag}`);
    };
    await show('methods',checkout([]),s.awaiting_payment,async()=>{
      await expect(card.getByRole('button',{name:w.start,exact:true})).toBeEnabled();
      for(const method of [r.card,r.whish,r.omt])await expect(card.getByRole('radio',{name:method,exact:true})).toBeEnabled();
      await expect(page.locator('.checkout-deadline')).toBeVisible();
    });
    await card.getByRole('radio',{name:r.whish,exact:true}).click();
    await expect.poll(()=>chosen).toEqual([{expected_revision:3,route:'whish'}]);
    await expect(card.getByRole('radio',{name:r.whish,exact:true})).toHaveAttribute('aria-checked','true');
    await show('pending',after('pending',false),s.payment_unknown,async()=>{
      await expect(card.locator('.bt-badge')).toHaveText(r.pending);
      await expect(card.getByRole('button',{name:w.complete,exact:true})).toBeVisible();
    });
    await show('declined',after('declined',true),s.awaiting_payment,async()=>{
      await expect(card.locator('.bt-badge')).toHaveText(r.declined);
      await expect(card.getByRole('button',{name:w.start,exact:true})).toBeEnabled();
    });
    await show('held',after('held',false),s.payment_unknown,async()=>{
      await expect(card.locator('.bt-badge')).toHaveText(r.held);
      await expect(card.getByRole('button',{name:w.start,exact:true})).toHaveCount(0);
    });
    await show('received',after('confirmed',false),s.paid_held,async()=>{
      await expect(card.getByText(r.paid,{exact:true})).toBeVisible();
    });
    await show('job-methods',job(checkout([])),s.awaiting_payment,async()=>{
      await expect(card.getByText(r.jobAmount,{exact:true})).toBeVisible();
      await expect(card.getByRole('button',{name:JOB_START[locale],exact:true})).toBeEnabled();
    });
    await card.getByRole('button',{name:JOB_START[locale],exact:true}).click();
    await expect.poll(()=>paidFor).toEqual([{expected_revision:3,route:'card',quote_revision:quote.revision,total_minor:JOB,currency:'USD'}]);
    await expect(card.locator('.bt-badge')).toHaveText(r.pending);
    await show('job-received',job(after('confirmed',false)),s.paid_held,async()=>{
      await expect(card.getByText(r.jobHeld,{exact:true})).toBeVisible();
    });
  });
}
