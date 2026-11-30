import {expect,test,type Page,type Request} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * FE-53: a successful reservation says what happened and what to do next.
 * It reads "<watch> is reserved for you. Pay by <Beirut time>." with a Pay now
 * button that opens the reservation. Enter on Reserve submits the form.
 */

const NOW=new Date('2026-11-28T02:50:00Z');
const at=(hours:number)=>new Date(NOW.getTime()+hours*3_600_000).toISOString();
const BUYER='5b0f3c1e-2a4d-4e6f-8a9b-0c1d2e3f4a5b',ORDER='0e7c3f5a-6b1d-4c8e-9a2f-1d3b5c7e9f01',LISTING='9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',WATCH='1f2e3d4c-5b6a-4978-8a6b-5c4d3e2f1a0b';
const api='/api/web/v1',orders=`${api}/orders/v1`;
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const watch={id:LISTING,revision:1,title:'Seiko 5 Automatic',brand:'Seiko',model:'5 Automatic',location:'Beirut',price:{amount:'220.00',currency:'USD'},sale_mode:'fixed',sale_state:'available',thumbnail:{id:'photo-1',url:'/demo/watches/seiko-5.jpg',alt:'Seiko 5 Automatic from the front'},published_at:'2026-11-01T00:00:00Z',ends_at:null,demo:true,description:'',condition:'',included_items:[],modified:false,modified_parts:[],photos:[]};
const context={listing:{id:LISTING,revision:1,physical_watch_id:WATCH,is_demo:true,facts:{brand:'Seiko',model:'5 Automatic',currency:'USD',price_minor:22000}},watch:{watch_id:WATCH,listing_id:LISTING,revision:2,status:'available',sale_mode:'fixed'}};
const quote={id:'quote-2',revision:1,subject_id:LISTING,subject_revision:1,purpose:'purchase',currency:'USD',price_minor:22000,buyer_fee_minor:660,shipping_minor:0,tax_minor:0,payable_minor:22660,sample:false,source:'listing',source_verified:true,schedule_id:'usd-v2',expires_at:at(0.5),reviewed_at:null,owner_id:BUYER};
const order={id:ORDER,watch_id:WATCH,listing_id:LISTING,quote_id:quote.id,is_demo:true,buyer_id:BUYER,seller_id:'seller-1',organization_id:null,state:'awaiting_notification',revision:1,currency:'USD',total_minor:22660,deadline:at(24),notified_at:null,initiation_extended_until:null,payment_method:null,payment_authority:false};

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
  en:{review:'See the total with fees',terms:'I accept this total of 226.60 USD. Fees are not refundable.',reserve:'Reserve this watch',
    reserved:'Seiko 5 Automatic is reserved for you. Pay by Sun 29 Nov, 4:50 AM (Beirut).',pay:'Pay now'},
  ar:{review:'اعرض المجموع مع الرسوم',terms:'أوافق على هذا المجموع البالغ ٢٢٦٫٦٠ دولار أمريكي. الرسوم غير قابلة للاسترداد.',reserve:'احجز هذه الساعة',
    reserved:'Seiko 5 Automatic محجوزة لك. ادفع بحلول الأحد ٢٩ نوفمبر، ٤:٥٠ ص (بيروت).',pay:'ادفع الآن'},
} as const;

for(const {locale,theme} of PREFERENCES){
  const w=words[locale];
  test.describe(`${locale} ${theme}`,()=>{
    test.beforeEach(async({context:browser,baseURL})=>{await chooseTheme(browser,baseURL!,theme);});

    test('the reservation says the watch is reserved, when to pay, and opens it with Pay now',async({page})=>{
      const reviewed:unknown[]=[],reserved:{body:unknown;key:string|null}[]=[];
      let mine:unknown[]=[],listed:unknown[]=[];
      await serve(page,{
        [`GET ${orders}/orders`]:()=>({body:{items:mine}}),
        [`GET ${orders}/me/reservations`]:()=>({body:{items:listed,next_cursor:null}}),
        [`GET ${orders}/checkout-context`]:()=>({body:context}),
        [`GET ${api}/catalog/v1/discovery/watches/${LISTING}`]:()=>({body:watch}),
        [`POST ${api}/pricing/v1/quotes`]:()=>({body:quote}),
        [`POST ${api}/pricing/v1/quotes/${quote.id}/review`]:request=>{reviewed.push(request.postDataJSON());return {body:{...quote,reviewed_at:NOW.toISOString()}};},
        [`POST ${orders}/exact-reservations`]:request=>{
          reserved.push({body:request.postDataJSON(),key:request.headers()['idempotency-key']??null});
          mine=[order];
          listed=[{reservation_id:ORDER,listing_id:LISTING,buyer_id:BUYER,state:'awaiting_notification',total_minor:22660,currency:'USD',revision:1,expires_at:null,is_demo:true}];
          return {body:{id:'reserve-1',request_id:'request-1',status:'succeeded',resource_id:ORDER,order}};
        },
      });
      await page.goto(`/${locale}/checkout?listing_id=${LISTING}`);
      // The reservations list has answered, and is empty, before anything is reserved.
      const list=page.locator('.checkout-reservations');
      await expect(list).toBeVisible();
      await expect(list.locator('.checkout-wait')).toHaveCount(0);
      await expect(list.getByRole('article')).toHaveCount(0);
      await page.getByRole('button',{name:w.review}).click();
      await page.getByRole('checkbox',{name:w.terms,exact:true}).check();
      const reserve=page.getByRole('button',{name:w.reserve});
      await reserve.focus();
      await page.keyboard.press('Enter');

      const panel=page.locator('.checkout-panel').first();
      const outcome=panel.getByRole('status').filter({hasText:w.reserved});
      await expect(outcome).toBeVisible();
      await expect(outcome.locator('p')).toHaveText(w.reserved);
      const pay=outcome.getByRole('link',{name:w.pay,exact:true});
      await expect(pay).toHaveAttribute('href',`/${locale}/checkout/${ORDER}`);
      await expect(page.locator('form.checkout-quote')).toHaveCount(0);
      // The list on the same page shows the new reservation without a reload.
      await expect(list.getByRole('article')).toHaveCount(1);
      await expect(list.getByRole('article').getByRole('link')).toHaveAttribute('href',`/${locale}/checkout/${ORDER}`);

      expect(reviewed).toEqual([{subject_id:LISTING,subject_revision:1,purpose:'purchase',source:'listing',currency:'USD',price_minor:22000,schedule_id:'usd-v2',quote_revision:1,payable_minor:22660}]);
      expect(reserved).toHaveLength(1);
      expect(reserved[0]!.body).toEqual({watch_id:WATCH,quote_id:quote.id,expected_revision:2});
      expect(reserved[0]!.key).toBeTruthy();

      // The confirmation stays the confirmation, never "you reserved this watch".
      await expect(panel.getByRole('status')).toHaveCount(1);

      await pay.click();
      await expect(page).toHaveURL(new RegExp(`/${locale}/checkout/${ORDER}$`));
    });
  });
}
