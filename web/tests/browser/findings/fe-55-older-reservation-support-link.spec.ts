import {expect,test,type Page,type Request} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * FE-55: an older reservation that cannot be paid here points to support.
 * It shows a Contact support link carrying the reservation reference, no pay
 * button, and the payment notice time exactly once.
 */

const NOW=new Date('2026-11-28T02:50:00Z');
const at=(hours:number)=>new Date(NOW.getTime()+hours*3_600_000).toISOString();
const BUYER='5b0f3c1e-2a4d-4e6f-8a9b-0c1d2e3f4a5b',ORDER='0e7c3f5a-6b1d-4c8e-9a2f-1d3b5c7e9f01',LISTING='9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',WATCH='1f2e3d4c-5b6a-4978-8a6b-5c4d3e2f1a0b';
const api='/api/web/v1',orders=`${api}/orders/v1`;
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const notified='2026-11-27T20:15:00Z';
const order={id:ORDER,watch_id:WATCH,listing_id:LISTING,quote_id:null,is_demo:true,buyer_id:BUYER,seller_id:'seller-1',organization_id:null,state:'awaiting_payment',revision:2,currency:'USD',total_minor:22660,deadline:at(48),notified_at:notified,initiation_extended_until:null,payment_method:'card',payment_authority:false};
const watch={id:LISTING,revision:1,title:'Seiko 5 Automatic',brand:'Seiko',model:'5 Automatic',location:'Beirut',price:{amount:'220.00',currency:'USD'},sale_mode:'fixed',sale_state:'reserved',thumbnail:{id:'photo-1',url:'/demo/watches/seiko-5.jpg',alt:'Seiko 5 Automatic from the front'},published_at:'2026-11-01T00:00:00Z',ends_at:null,demo:true,description:'',condition:'',included_items:[],modified:false,modified_parts:[],photos:[]};
const checkout={financial_readiness:{schema_version:3,order_id:ORDER,revision:2,state:'unpaid',held_minor:0,reserved_minor:0,movement_status:'none',currency:'USD',simulated:true,payment_authority:false},order:{id:ORDER,revision:2,state:'awaiting_payment',order_kind:'sale',currency:'USD',total_minor:22660,deadline:order.deadline,notified_at:notified,initiation_extended_until:null,payment_method:'card'},pricing_commit_state:'acknowledged',method_deadlines:{card:at(24),whish:at(48),omt:at(48)},quote:null,attempts:[],simulated:true,payable:false,requires_current_quote:true,server_time:NOW.toISOString()};
const reserved={action:'reserve',reason:'',revision:1,occurred_at:'2026-11-27T19:40:00Z'};
const noticed={action:'payment-notified',reason:'',revision:2,occurred_at:notified};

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
const orderPage=(history:unknown[]):Answers=>({
  [`GET ${orders}/orders/${ORDER}`]:()=>({body:{order,history}}),
  [`GET ${orders}/orders/${ORDER}/checkout`]:()=>({body:checkout}),
  [`GET ${orders}/orders`]:()=>({body:{items:[order]}}),
  [`GET ${api}/catalog/v1/discovery/watches/${LISTING}`]:()=>({body:watch}),
});

const words={
  en:{legacy:'This older reservation cannot be paid here. Contact support with your reservation reference.',support:'Contact support',
    history:'History',details:'Details',notice:'Payment notice sent',noticeTime:'Fri 27 Nov, 10:15 PM (Beirut)'},
  ar:{legacy:'لا يمكن دفع هذا الحجز القديم هنا. تواصل مع الدعم مع مرجع حجزك.',support:'تواصل مع الدعم',
    history:'السجل',details:'التفاصيل',notice:'أُرسل إشعار الدفع',noticeTime:'الجمعة ٢٧ نوفمبر، ١٠:١٥ م (بيروت)'},
} as const;

for(const {locale,theme} of PREFERENCES){
  const w=words[locale];
  test.describe(`${locale} ${theme}`,()=>{
    test.beforeEach(async({context,baseURL})=>{await chooseTheme(context,baseURL!,theme);});

    /** Opens both folded sections so every notice time on the page is visible. */
    async function openAll(page:Page){
      for(const label of [w.history,w.details]){
        const trigger=page.getByRole('button',{name:label,exact:true});
        await trigger.click();
        await expect(trigger).toHaveAttribute('aria-expanded','true');
      }
    }

    test('an older reservation offers support with its reference and no pay button',async({page})=>{
      await serve(page,orderPage([reserved,noticed]));
      await page.goto(`/${locale}/checkout/${ORDER}`);
      const card=page.locator('.checkout-payment');
      await expect(card.getByText(w.legacy,{exact:true})).toBeVisible();
      const support=card.getByRole('link',{name:w.support,exact:true});
      await expect(support).toHaveCount(1);
      await expect(support).toHaveAttribute('href',`/${locale}/help?reference=${ORDER}#help-support`);
      await expect(card.locator('.checkout-pay')).toHaveCount(0);
      await expect(card.getByRole('radiogroup')).toHaveCount(0);
    });

    test('the notice time shows once when the history already has it',async({page})=>{
      await serve(page,orderPage([reserved,noticed]));
      await page.goto(`/${locale}/checkout/${ORDER}`);
      await openAll(page);
      const body=page.locator('.checkout-order');
      await expect(body.getByText(w.notice,{exact:true})).toHaveCount(1);
      await expect(body.locator(`time[datetime="${notified}"]`)).toHaveCount(1);
      await expect(body.locator(`time[datetime="${notified}"]`)).toHaveText(w.noticeTime);
    });

    test('the notice time shows once under Details when the history lacks it',async({page})=>{
      await serve(page,orderPage([reserved]));
      await page.goto(`/${locale}/checkout/${ORDER}`);
      await openAll(page);
      const details=page.locator(`#${await page.getByRole('button',{name:w.details,exact:true}).getAttribute('aria-controls')}`);
      await expect(page.locator('.checkout-order').getByText(w.notice,{exact:true})).toHaveCount(1);
      await expect(details.getByText(w.notice,{exact:true})).toBeVisible();
      await expect(page.locator(`.checkout-order time[datetime="${notified}"]`)).toHaveCount(1);
      await expect(details.locator(`time[datetime="${notified}"]`)).toHaveText(w.noticeTime);
    });
  });
}
