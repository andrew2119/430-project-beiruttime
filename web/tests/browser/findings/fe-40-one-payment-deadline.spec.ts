import {expect,test,type Page,type Request} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * FE-40: the order page shows exactly one payment deadline.
 * It is the deadline of the chosen payment method, in the shared Beirut date and
 * time format with the time left, and it follows a change of method. The rule
 * about the payment clock is one sentence.
 */

const NOW=new Date('2026-11-28T02:50:00Z');
const at=(hours:number)=>new Date(NOW.getTime()+hours*3_600_000).toISOString();
const BUYER='5b0f3c1e-2a4d-4e6f-8a9b-0c1d2e3f4a5b',ORDER='0e7c3f5a-6b1d-4c8e-9a2f-1d3b5c7e9f01',LISTING='9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',WATCH='1f2e3d4c-5b6a-4978-8a6b-5c4d3e2f1a0b';
const api='/api/web/v1',orders=`${api}/orders/v1`;
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const order={id:ORDER,watch_id:WATCH,listing_id:LISTING,quote_id:'quote-1',is_demo:true,buyer_id:BUYER,seller_id:'seller-1',organization_id:null,state:'awaiting_payment',revision:3,currency:'USD',total_minor:22660,deadline:at(48),notified_at:NOW.toISOString(),initiation_extended_until:null,payment_method:'card',payment_authority:false};
const watch={id:LISTING,revision:1,title:'Seiko 5 Automatic',brand:'Seiko',model:'5 Automatic',location:'Beirut',price:{amount:'220.00',currency:'USD'},sale_mode:'fixed',sale_state:'reserved',thumbnail:{id:'photo-1',url:'/demo/watches/seiko-5.jpg',alt:'Seiko 5 Automatic from the front'},published_at:'2026-11-01T00:00:00Z',ends_at:null,demo:true,description:'',condition:'',included_items:[],modified:false,modified_parts:[],photos:[]};
const quote={id:'quote-1',revision:1,subject_id:LISTING,subject_revision:1,purpose:'purchase',currency:'USD',price_minor:22000,buyer_fee_minor:660,shipping_minor:0,tax_minor:0,payable_minor:22660,sample:false,source:'listing',source_verified:true,schedule_id:'usd-v2',expires_at:null,reviewed_at:NOW.toISOString(),owner_id:BUYER};
const checkout=(method:'card'|'whish'|'omt')=>({financial_readiness:{schema_version:3,order_id:ORDER,revision:3,state:'unpaid',held_minor:0,reserved_minor:0,movement_status:'none',currency:'USD',simulated:true,payment_authority:false},order:{id:ORDER,revision:3,state:'awaiting_payment',order_kind:'sale',currency:'USD',total_minor:22660,deadline:order.deadline,notified_at:order.notified_at,initiation_extended_until:null,payment_method:method},pricing_commit_state:'acknowledged',method_deadlines:{card:at(24),whish:at(48),omt:at(48)},quote,attempts:[],simulated:true,payable:true,requires_current_quote:false,server_time:NOW.toISOString()});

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
  en:{method:'Payment method',card:'Card',whish:'Whish Money',
    card24:'Pay by Sun 29 Nov, 4:50 AM (Beirut) - 24 hours left',whish48:'Pay by Mon 30 Nov, 4:50 AM (Beirut) - 2 days left',
    open23:'Pay by Sun 29 Nov, 3:50 AM (Beirut) - 23 hours left',
    clock:'Card gives you 24 hours from your payment notice and Whish Money or OMT Pay 48 hours; changing the method never restarts the clock, and starting a payment before the deadline gives you 24 more hours to finish it, once.'},
  ar:{method:'طريقة الدفع',card:'بطاقة',whish:'ويش موني',
    card24:'ادفع بحلول الأحد ٢٩ نوفمبر، ٤:٥٠ ص (بيروت) - يتبقى ٢٤ ساعة',whish48:'ادفع بحلول الاثنين ٣٠ نوفمبر، ٤:٥٠ ص (بيروت) - يتبقى يومان',
    open23:'ادفع بحلول الأحد ٢٩ نوفمبر، ٣:٥٠ ص (بيروت) - يتبقى ٢٣ ساعة',
    clock:'تمنحك البطاقة ٢٤ ساعة من إشعار الدفع، ويمنحك ويش موني أو أو إم تي باي ٤٨ ساعة؛ وتغيير الطريقة لا يعيد بدء المهلة، وبدء الدفع قبل انتهاء المهلة يمنحك ٢٤ ساعة إضافية لإتمامه، مرة واحدة.'},
} as const;
/** Any sentence about when to pay, in either language. */
const payByAnywhere=/Pay by|Finish paying by|ادفع بحلول|أكمل الدفع بحلول/;

for(const {locale,theme} of PREFERENCES){
  const w=words[locale];
  test.describe(`${locale} ${theme}`,()=>{
    test.beforeEach(async({context,baseURL})=>{await chooseTheme(context,baseURL!,theme);});

    test('one deadline line follows the chosen payment method',async({page})=>{
      let method:'card'|'whish'|'omt'='card';
      const chosen:unknown[]=[];
      await serve(page,{
        [`GET ${orders}/orders/${ORDER}`]:()=>({body:{order:{...order,payment_method:method},history:[]}}),
        [`GET ${orders}/orders/${ORDER}/checkout`]:()=>({body:checkout(method)}),
        [`GET ${orders}/orders`]:()=>({body:{items:[order]}}),
        [`GET ${api}/catalog/v1/discovery/watches/${LISTING}`]:()=>({body:watch}),
        [`POST ${orders}/orders/${ORDER}/payment-method`]:request=>{
          const sent=request.postDataJSON() as {route:'card'|'whish'|'omt'};
          chosen.push(sent.route);method=sent.route;
          return {body:{id:'method-1',request_id:'request-1',status:'succeeded',order:{...order,payment_method:method}}};
        },
      });
      await page.goto(`/${locale}/checkout/${ORDER}`);
      const body=page.locator('.checkout-order');
      const deadline=body.locator('[data-deadline]');
      await expect(deadline).toHaveCount(1);
      await expect(deadline).toHaveText(w.card24);
      await expect(body.locator('p, dd, span').filter({hasText:payByAnywhere})).toHaveCount(1);

      const methods=page.getByRole('radiogroup',{name:w.method});
      await expect(methods.getByRole('radio')).toHaveCount(3);
      await expect(methods.getByRole('radio',{name:w.card})).toHaveAttribute('aria-checked','true');
      await methods.getByRole('radio',{name:w.whish}).click();

      await expect(deadline).toHaveText(w.whish48);
      await expect(deadline).toHaveCount(1);
      await expect(body.locator('p, dd, span').filter({hasText:payByAnywhere})).toHaveCount(1);
      expect(chosen).toEqual(['whish']);

      // The choice holds after a reload because the reservation keeps it.
      await page.reload();
      await expect(deadline).toHaveText(w.whish48);
    });

    // Notified 25 hours ago with no method chosen: the card window passed, Whish Money and OMT Pay are open.
    test('a passed card window does not end the clock before a method is chosen',async({page})=>{
      const late={deadline:at(23),notified_at:at(-25),payment_method:null};
      const read=checkout('card');
      await serve(page,{
        [`GET ${orders}/orders/${ORDER}`]:()=>({body:{order:{...order,...late},history:[]}}),
        [`GET ${orders}/orders/${ORDER}/checkout`]:()=>({body:{...read,order:{...read.order,...late},method_deadlines:{card:at(-1),whish:at(23),omt:at(23)}}}),
        [`GET ${orders}/orders`]:()=>({body:{items:[order]}}),
        [`GET ${api}/catalog/v1/discovery/watches/${LISTING}`]:()=>({body:watch}),
      });
      await page.goto(`/${locale}/checkout/${ORDER}`);
      // The method list appears only once the payment read has answered.
      await expect(page.getByRole('radiogroup',{name:w.method})).toBeVisible();
      await expect(page.locator('.checkout-order [data-deadline]')).toHaveText(w.open23);
    });

    test('the payment clock rule is one sentence',async({page})=>{
      await serve(page,{
        [`GET ${orders}/orders/${ORDER}`]:()=>({body:{order,history:[]}}),
        [`GET ${orders}/orders/${ORDER}/checkout`]:()=>({body:checkout('card')}),
        [`GET ${orders}/orders`]:()=>({body:{items:[order]}}),
        [`GET ${api}/catalog/v1/discovery/watches/${LISTING}`]:()=>({body:watch}),
      });
      await page.goto(`/${locale}/checkout/${ORDER}`);
      const rule=page.locator('.checkout-payment').getByText(w.clock,{exact:true});
      await expect(rule).toBeVisible();
      const text=(await rule.innerText()).trim();
      expect(text.match(/[.!?؟](\s|$)/g)?.length,'one sentence').toBe(1);
    });
  });
}
