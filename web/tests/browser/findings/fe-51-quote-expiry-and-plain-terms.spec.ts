import {expect,test,type Page,type Request} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * FE-51: the quote says when it ends and the tick says what the buyer accepts.
 * The quote reads "This quote is valid until <Beirut time>", carries no seller
 * commission line and no revision, and the tick names the total and that fees
 * are not refundable. Reserve stays in place, unavailable, until the tick.
 */

const NOW=new Date('2026-11-28T02:50:00Z');
const at=(hours:number)=>new Date(NOW.getTime()+hours*3_600_000).toISOString();
const BUYER='5b0f3c1e-2a4d-4e6f-8a9b-0c1d2e3f4a5b',LISTING='9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',WATCH='1f2e3d4c-5b6a-4978-8a6b-5c4d3e2f1a0b';
const api='/api/web/v1',orders=`${api}/orders/v1`;
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const watch={id:LISTING,revision:1,title:'Seiko 5 Automatic',brand:'Seiko',model:'5 Automatic',location:'Beirut',price:{amount:'220.00',currency:'USD'},sale_mode:'fixed',sale_state:'available',thumbnail:{id:'photo-1',url:'/demo/watches/seiko-5.jpg',alt:'Seiko 5 Automatic from the front'},published_at:'2026-11-01T00:00:00Z',ends_at:null,demo:true,description:'',condition:'',included_items:[],modified:false,modified_parts:[],photos:[]};
const context={listing:{id:LISTING,revision:1,physical_watch_id:WATCH,is_demo:true,facts:{brand:'Seiko',model:'5 Automatic',currency:'USD',price_minor:22000}},watch:{watch_id:WATCH,listing_id:LISTING,revision:2,status:'available',sale_mode:'fixed'}};
const quote={id:'quote-2',revision:1,subject_id:LISTING,subject_revision:1,purpose:'purchase',currency:'USD',price_minor:22000,buyer_fee_minor:660,shipping_minor:0,tax_minor:0,payable_minor:22660,sample:false,source:'listing',source_verified:true,schedule_id:'usd-v2',expires_at:at(0.5),reviewed_at:null,owner_id:BUYER};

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
const checkoutPage:Answers={
  [`GET ${orders}/orders`]:()=>({body:{items:[]}}),
  [`GET ${orders}/me/reservations`]:()=>({body:{items:[],next_cursor:null}}),
  [`GET ${orders}/checkout-context`]:()=>({body:context}),
  [`GET ${api}/catalog/v1/discovery/watches/${LISTING}`]:()=>({body:watch}),
};

const words={
  en:{review:'See the total with fees',validUntil:'This quote is valid until Sat 28 Nov, 5:20 AM (Beirut).',
    lines:['Watch price','Buyer fee','Shipping','Tax','Total'],total:'226.60 USD',
    terms:'I accept this total of 226.60 USD. Fees are not refundable.',reserve:'Reserve this watch',acceptFirst:'Tick the box above to reserve this watch.'},
  ar:{review:'اعرض المجموع مع الرسوم',validUntil:'هذا العرض صالح حتى السبت ٢٨ نوفمبر، ٥:٢٠ ص (بيروت).',
    lines:['سعر الساعة','رسم المشتري','الشحن','الضريبة','المجموع'],total:'٢٢٦٫٦٠ دولار أمريكي',
    terms:'أوافق على هذا المجموع البالغ ٢٢٦٫٦٠ دولار أمريكي. الرسوم غير قابلة للاسترداد.',reserve:'احجز هذه الساعة',acceptFirst:'ضع علامة في المربع أعلاه لتحجز هذه الساعة.'},
} as const;
/** Seller commission and revision wording in either language. */
const hidden=/commission|revision|عمولة|مراجعة|النسخة/i;

for(const {locale,theme} of PREFERENCES){
  const w=words[locale];
  test.describe(`${locale} ${theme}`,()=>{
    test.beforeEach(async({context:browser,baseURL})=>{await chooseTheme(browser,baseURL!,theme);});

    test('the quote says when it ends and holds only buyer lines',async({page})=>{
      const asked:unknown[]=[];
      await serve(page,{...checkoutPage,[`POST ${api}/pricing/v1/quotes`]:request=>{asked.push(request.postDataJSON());return {body:quote};}});
      await page.goto(`/${locale}/checkout?listing_id=${LISTING}`);
      await page.getByRole('button',{name:w.review}).click();

      const form=page.locator('form.checkout-quote');
      await expect(form.getByText(w.validUntil,{exact:true})).toBeVisible();
      await expect(form.locator('.checkout-line dt')).toHaveText([...w.lines]);
      await expect(form.locator('.checkout-line[data-total] dd')).toHaveText(w.total);
      expect(await form.innerText()).not.toMatch(hidden);
      expect(asked).toEqual([{subject_id:LISTING,subject_revision:1,purpose:'purchase',source:'listing',currency:'USD',price_minor:22000,schedule_id:'usd-v2'}]);
    });

    test('the tick names the total and Reserve waits for it in place',async({page})=>{
      await serve(page,{...checkoutPage,[`POST ${api}/pricing/v1/quotes`]:()=>({body:quote})});
      await page.goto(`/${locale}/checkout?listing_id=${LISTING}`);
      await page.getByRole('button',{name:w.review}).click();

      const form=page.locator('form.checkout-quote');
      const tick=form.getByRole('checkbox',{name:w.terms,exact:true});
      await expect(tick).not.toBeChecked();
      const reserve=form.getByRole('button',{name:w.reserve});
      await expect(reserve).toBeVisible();
      await expect(reserve).toBeDisabled();
      const reason=form.getByText(w.acceptFirst,{exact:true});
      await expect(reason).toBeVisible();
      const button=(await reserve.boundingBox())!,caption=(await reason.boundingBox())!;
      expect(caption.y,'the reason sits under the button').toBeGreaterThanOrEqual(button.y+button.height-1);

      await tick.check();
      await expect(reserve).toBeEnabled();
      await expect(reason).toHaveCount(0);
      const after=(await reserve.boundingBox())!;
      expect([after.x,after.y],'Reserve keeps its place').toEqual([button.x,button.y]);
    });
  });
}
