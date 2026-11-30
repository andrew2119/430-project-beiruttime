import {expect,test,type Page,type Request} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * FE-52: on a phone the acceptance tick is easy to hit.
 * At 390x844 the acceptance row measures at least 44 by 44 pixels, and tapping
 * either the box or its label text ticks it.
 */

test.use({viewport:{width:390,height:844},deviceScaleFactor:3,isMobile:true,hasTouch:true});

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
  [`POST ${api}/pricing/v1/quotes`]:()=>({body:quote}),
};

const words={
  en:{review:'See the total with fees',terms:'I accept this total of 226.60 USD. Fees are not refundable.'},
  ar:{review:'اعرض المجموع مع الرسوم',terms:'أوافق على هذا المجموع البالغ ٢٢٦٫٦٠ دولار أمريكي. الرسوم غير قابلة للاسترداد.'},
} as const;

/** Opens checkout on a phone and asks for the exact total, so the tick shows. */
async function openQuote(page:Page,locale:'en'|'ar'){
  await serve(page,checkoutPage);
  await page.goto(`/${locale}/checkout?listing_id=${LISTING}`);
  await page.getByRole('button',{name:words[locale].review}).tap();
  const row=page.locator('form.checkout-quote .bt-field[data-inline]');
  await expect(row).toHaveCount(1);
  await row.scrollIntoViewIfNeeded();
  return {row,tick:row.getByRole('checkbox',{name:words[locale].terms,exact:true}),label:row.locator('label.bt-field-label'),control:row.locator('.bt-check-control')};
}

for(const {locale,theme} of PREFERENCES){
  test.describe(`${locale} ${theme}`,()=>{
    test.beforeEach(async({context:browser,baseURL})=>{await chooseTheme(browser,baseURL!,theme);});

    test('the acceptance row, its label and its box are each at least 44 by 44',async({page})=>{
      const {row,label,control}=await openQuote(page,locale);
      for(const part of [row,label,control]){
        const box=(await part.boundingBox())!;
        expect(box.width).toBeGreaterThanOrEqual(44);
        expect(box.height).toBeGreaterThanOrEqual(44);
      }
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    });

    test('tapping the label text or the box ticks it',async({page})=>{
      const {tick,label,control}=await openQuote(page,locale);
      await expect(tick).not.toBeChecked();
      await label.tap();
      await expect(tick).toBeChecked();
      await label.tap();
      await expect(tick).not.toBeChecked();
      await control.tap();
      await expect(tick).toBeChecked();
      await control.tap();
      await expect(tick).not.toBeChecked();
    });

    // Turns on once the foundation inline field makes its whole row one target.
    test.fixme('every point of the acceptance row ticks it, the space between box and label included',async({page})=>{
      const {row,tick,label,control}=await openQuote(page,locale);
      const rowBox=(await row.boundingBox())!,labelBox=(await label.boundingBox())!,controlBox=(await control.boundingBox())!;
      const gapStart=Math.min(labelBox.x+labelBox.width,controlBox.x+controlBox.width),gapEnd=Math.max(labelBox.x,controlBox.x);
      const points=[[(gapStart+gapEnd)/2,rowBox.y+rowBox.height/2],[controlBox.x+controlBox.width/2,rowBox.y+1],[controlBox.x+controlBox.width/2,rowBox.y+rowBox.height-1]];
      let ticked=false;
      for(const [x,y] of points){
        await page.touchscreen.tap(x!,y!);
        ticked=!ticked;
        if(ticked)await expect(tick).toBeChecked();else await expect(tick).not.toBeChecked();
      }
    });
  });
}
