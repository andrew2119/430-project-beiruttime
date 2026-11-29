import {expect,test,type Page,type Request} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * FE-37: a payment that could not start says so in plain words.
 * A refused start says nothing was charged, offers one Try again with focus on
 * it, a Contact support link carrying the support reference and the time left.
 * Only a real time-out says the payment could not be confirmed, and it says the
 * same after every reload.
 */

const NOW=new Date('2026-11-28T02:50:00Z');
const at=(hours:number)=>new Date(NOW.getTime()+hours*3_600_000).toISOString();
const BUYER='5b0f3c1e-2a4d-4e6f-8a9b-0c1d2e3f4a5b',ORDER='0e7c3f5a-6b1d-4c8e-9a2f-1d3b5c7e9f01',LISTING='9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',WATCH='1f2e3d4c-5b6a-4978-8a6b-5c4d3e2f1a0b';
const api='/api/web/v1',orders=`${api}/orders/v1`;
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const order={id:ORDER,watch_id:WATCH,listing_id:LISTING,quote_id:'quote-1',is_demo:true,buyer_id:BUYER,seller_id:'seller-1',organization_id:null,state:'awaiting_payment',revision:3,currency:'USD',total_minor:22660,deadline:at(48),notified_at:NOW.toISOString(),initiation_extended_until:null,payment_method:'card',payment_authority:false};
const watch={id:LISTING,revision:1,title:'Seiko 5 Automatic',brand:'Seiko',model:'5 Automatic',location:'Beirut',price:{amount:'220.00',currency:'USD'},sale_mode:'fixed',sale_state:'reserved',thumbnail:{id:'photo-1',url:'/demo/watches/seiko-5.jpg',alt:'Seiko 5 Automatic from the front'},published_at:'2026-11-01T00:00:00Z',ends_at:null,demo:true,description:'',condition:'',included_items:[],modified:false,modified_parts:[],photos:[]};
const quote={id:'quote-1',revision:1,subject_id:LISTING,subject_revision:1,purpose:'purchase',currency:'USD',price_minor:22000,buyer_fee_minor:660,shipping_minor:0,tax_minor:0,payable_minor:22660,sample:false,source:'listing',source_verified:true,schedule_id:'usd-v2',expires_at:null,reviewed_at:NOW.toISOString(),owner_id:BUYER};
const checkout={financial_readiness:{schema_version:3,order_id:ORDER,revision:3,state:'unpaid',held_minor:0,reserved_minor:0,movement_status:'none',currency:'USD',simulated:true,payment_authority:false},order:{id:ORDER,revision:3,state:'awaiting_payment',order_kind:'sale',currency:'USD',total_minor:22660,deadline:order.deadline,notified_at:order.notified_at,initiation_extended_until:null,payment_method:'card'},pricing_commit_state:'acknowledged',method_deadlines:{card:at(24),whish:at(48),omt:at(48)},quote,attempts:[],simulated:true,payable:true,requires_current_quote:false,server_time:NOW.toISOString()};

type Answer={status?:number;body?:unknown;timeout?:boolean};
type Answers=Record<string,(request:Request)=>Answer>;
/** Signs the buyer in and answers the page's own requests; anything else is an outage. */
async function serve(page:Page,answers:Answers){
  await page.clock.setFixedTime(NOW);
  await page.route('**/api/**',async route=>{
    const request=route.request(),key=`${request.method()} ${new URL(request.url()).pathname}`;
    const answer=key===`POST ${api}/identity/v1/accounts/refresh`?{body:session}:answers[key]?.(request)??{status:503,body:{error:{code:'unavailable',request_id:'support-test'}}};
    if(answer.timeout)return route.abort('timedout');
    await route.fulfill({status:answer.status??200,contentType:'application/json',body:JSON.stringify(answer.body)});
  });
}
const orderPage:Answers={
  [`GET ${orders}/orders/${ORDER}`]:()=>({body:{order,history:[]}}),
  [`GET ${orders}/orders/${ORDER}/checkout`]:()=>({body:checkout}),
  [`GET ${orders}/orders`]:()=>({body:{items:[order]}}),
  [`GET ${api}/catalog/v1/discovery/watches/${LISTING}`]:()=>({body:watch}),
};
const start=`POST ${orders}/orders/${ORDER}/payment-attempts`;

const words={
  en:{start:'Pay 226.60 USD (simulated)',notStarted:'We could not start the payment. Nothing was charged.',timeLeft:'You have 24 hours left to pay.',retry:'Try again',support:'Contact support',
    uncertain:'We could not confirm the payment yet. Do not pay again; check Reservations or contact support with the reference.'},
  ar:{start:'ادفع ٢٢٦٫٦٠ دولار أمريكي (تجريبي)',notStarted:'لم نتمكن من بدء الدفع. لم يُخصم أي مبلغ.',timeLeft:'يتبقى لك ٢٤ ساعة للدفع.',retry:'حاول مرة أخرى',support:'تواصل مع الدعم',
    uncertain:'لم نتمكن من تأكيد الدفع بعد. لا تدفع مرة أخرى؛ راجع الحجوزات أو تواصل مع الدعم مع المرجع.'},
} as const;
/** Operation and reconcile wording in either language; English leaking into Arabic counts too. */
const machinery=/operation|reconcil|idempoten|attempt|تسوية|مطابقة/i;

for(const {locale,theme} of PREFERENCES){
  const w=words[locale];
  test.describe(`${locale} ${theme}`,()=>{
    test.beforeEach(async({context,baseURL})=>{await chooseTheme(context,baseURL!,theme);});

    test('a refused start says nothing was charged and offers one Try again',async({page})=>{
      let starts=0;
      await serve(page,{...orderPage,[start]:()=>{starts++;return {status:409,body:{error:{code:'recovery_assignment_missing',request_id:'support-4821'}}};}});
      await page.goto(`/${locale}/checkout/${ORDER}`);
      const card=page.locator('.checkout-payment'),pay=card.locator('.checkout-pay .bt-button');
      await expect(pay).toHaveText(w.start);
      await pay.click();

      await expect(card.getByRole('alert')).toHaveText(w.notStarted);
      await expect(card.getByText(w.timeLeft,{exact:true})).toBeVisible();
      await expect(pay).toHaveText(w.retry);
      await expect(pay).toBeFocused();
      await expect(page.locator('.checkout-order').getByRole('button',{name:w.retry})).toHaveCount(1);
      const support=card.getByRole('link',{name:w.support});
      await expect(support).toHaveCount(1);
      await expect(support).toHaveAttribute('href',`/${locale}/help?reference=support-4821#help-support`);
      await expect(card.getByText(w.uncertain)).toHaveCount(0);
      expect(await page.locator('.checkout-order').innerText()).not.toMatch(machinery);
      expect(starts).toBe(1);

      // A refusal leaves nothing waiting, so a reload offers a fresh start.
      await page.reload();
      await expect(pay).toHaveText(w.start);
      await expect(card.getByText(w.uncertain)).toHaveCount(0);
    });

    test('only a real time-out says the payment could not be confirmed, after every reload',async({page})=>{
      await serve(page,{...orderPage,[start]:()=>({timeout:true})});
      await page.goto(`/${locale}/checkout/${ORDER}`);
      const card=page.locator('.checkout-payment');
      await card.locator('.checkout-pay .bt-button').click();

      for(const round of [0,1,2]){
        if(round)await page.reload();
        await expect(card.getByRole('status').filter({hasText:w.uncertain})).toBeVisible();
        await expect(card.getByText(w.notStarted)).toHaveCount(0);
        await expect(card.locator('.checkout-pay')).toHaveCount(0);
        await expect(card.getByRole('button',{name:w.retry})).toHaveCount(1);
        await expect(card.getByRole('link',{name:w.support})).toHaveAttribute('href',`/${locale}/help?reference=${ORDER}#help-support`);
        expect(await page.locator('.checkout-order').innerText()).not.toMatch(machinery);
      }
    });
  });
}
