import {expect,test,type Page,type Request} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * FE-54: the payment card speaks plainly.
 * It carries one note, "This is a demo. No real money moves.", the button reads
 * "Pay <amount> (simulated)", and no engineering word shows before or after a
 * payment starts.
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

const words={
  en:{demo:'This is a demo. No real money moves.',start:'Pay 226.60 USD (simulated)',started:'Payment started, not paid yet',complete:'Complete the payment (simulated)'},
  ar:{demo:'هذا عرض تجريبي. لا تُنقل أموال حقيقية.',start:'ادفع ٢٢٦٫٦٠ دولار أمريكي (تجريبي)',started:'بدأ الدفع ولم يكتمل بعد',complete:'أكمل الدفع (تجريبي)'},
} as const;
/** The demo note in either language. */
const noRealMoney=/No real money moves|لا تُنقل أموال حقيقية/;
/** Engineering words in either language; English leaking into Arabic counts too. */
const engineering=/operation|reconcil|revision|idempoten|ledger|attempt|sandbox|provider|authority|payload|endpoint|تسوية|مطابقة/i;

for(const {locale,theme} of PREFERENCES){
  const w=words[locale];
  test.describe(`${locale} ${theme}`,()=>{
    test.beforeEach(async({context,baseURL})=>{await chooseTheme(context,baseURL!,theme);});

    test('one demo note and a button that names the amount',async({page})=>{
      await serve(page,{
        [`GET ${orders}/orders/${ORDER}`]:()=>({body:{order,history:[]}}),
        [`GET ${orders}/orders/${ORDER}/checkout`]:()=>({body:checkout([])}),
        [`GET ${orders}/orders`]:()=>({body:{items:[order]}}),
        [`GET ${api}/catalog/v1/discovery/watches/${LISTING}`]:()=>({body:watch}),
      });
      await page.goto(`/${locale}/checkout/${ORDER}`);
      const card=page.locator('.checkout-payment');
      const pay=card.locator('.checkout-pay .bt-button');
      await expect(pay).toHaveText(w.start);
      await expect(card.getByRole('button',{name:w.start,exact:true})).toBeEnabled();
      await expect(card.getByText(w.demo,{exact:true})).toHaveCount(1);
      await expect(page.locator('.checkout-order').getByText(noRealMoney)).toHaveCount(1);
      expect(await page.locator('.checkout-order').innerText()).not.toMatch(engineering);
    });

    test('a started payment still shows no engineering words',async({page})=>{
      await serve(page,{
        [`GET ${orders}/orders/${ORDER}`]:()=>({body:{order,history:[]}}),
        [`GET ${orders}/orders/${ORDER}/checkout`]:()=>({body:checkout([attempt])}),
        [`GET ${orders}/orders`]:()=>({body:{items:[order]}}),
        [`GET ${api}/catalog/v1/discovery/watches/${LISTING}`]:()=>({body:watch}),
      });
      await page.goto(`/${locale}/checkout/${ORDER}`);
      const card=page.locator('.checkout-payment');
      await expect(card.locator('.bt-badge')).toHaveText(w.started);
      await expect(card.getByRole('button',{name:w.complete,exact:true})).toBeVisible();
      // The payment's own reference is never written on the buyer's screen.
      await expect(card).not.toContainText(attempt.reference);
      await expect(card.getByText(w.demo,{exact:true})).toHaveCount(1);
      await expect(page.locator('.checkout-order').getByText(noRealMoney)).toHaveCount(1);
      expect(await page.locator('.checkout-order').innerText()).not.toMatch(engineering);
    });
  });
}
