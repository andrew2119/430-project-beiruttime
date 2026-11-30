import {expect,test,type Page,type Request} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * FE-39: the order page is named after the watch.
 * The heading reads "Your reservation: <watch>" with the photo, state, total and
 * deadline at the top. The history sits lower in a collapsed section. Details
 * copies the reservation reference for support; no id is written on the buyer's
 * screen unless the browser refuses the copy. Versions are shown to staff only.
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
const history=[{action:'reserve',reason:'',revision:1,occurred_at:'2026-11-28T02:40:00Z'},{action:'payment-notified',reason:'',revision:2,occurred_at:NOW.toISOString()}];

type Answer={status?:number;body?:unknown;wait?:Promise<void>};
type Answers=Record<string,(request:Request)=>Answer>;
/** Signs the buyer in and answers the page's own requests; anything else is an outage. */
async function serve(page:Page,answers:Answers){
  await page.clock.setFixedTime(NOW);
  await page.route('**/api/**',async route=>{
    const request=route.request(),key=`${request.method()} ${new URL(request.url()).pathname}`;
    const answer=key===`POST ${api}/identity/v1/accounts/refresh`?{body:session}:answers[key]?.(request)??{status:503,body:{error:{code:'unavailable',request_id:'support-test'}}};
    await answer.wait;
    await route.fulfill({status:answer.status??200,contentType:'application/json',body:JSON.stringify(answer.body)});
  });
}
const detail=`GET ${orders}/orders/${ORDER}`;
const orderPage:Answers={
  [detail]:()=>({body:{order,history}}),
  [`GET ${orders}/orders/${ORDER}/checkout`]:()=>({body:checkout}),
  [`GET ${orders}/orders`]:()=>({body:{items:[order]}}),
  [`GET ${api}/catalog/v1/discovery/watches/${LISTING}`]:()=>({body:watch}),
};

const words={
  en:{title:'Your reservation: Seiko 5 Automatic',state:'Awaiting payment',total:'226.60 USD',deadline:'Pay by Sun 29 Nov, 4:50 AM (Beirut) - 24 hours left',history:'History',details:'Details',job:'Service job',
    copy:'Copy reservation reference',copied:'Reservation reference copied.',refused:'Copying did not work. Reservation reference:',version:'Version',failed:'This reservation could not load.',retry:'Try again',loading:'Checking current state…'},
  ar:{title:'حجزك: Seiko 5 Automatic',state:'بانتظار الدفع',total:'٢٢٦٫٦٠ دولار أمريكي',deadline:'ادفع بحلول الأحد ٢٩ نوفمبر، ٤:٥٠ ص (بيروت) - يتبقى ٢٤ ساعة',history:'السجل',details:'التفاصيل',job:'طلب خدمة',
    copy:'انسخ مرجع الحجز',copied:'نُسخ مرجع الحجز.',refused:'تعذّر النسخ. مرجع الحجز:',version:'النسخة',failed:'تعذّر تحميل هذا الحجز.',retry:'حاول مرة أخرى',loading:'جارٍ التحقق من الحالة الحالية…'},
} as const;

for(const {locale,theme} of PREFERENCES){
  const w=words[locale];
  test.describe(`${locale} ${theme}`,()=>{
    test.beforeEach(async({context,baseURL})=>{await chooseTheme(context,baseURL!,theme);});

    test('the heading names the watch and the top card says what matters',async({page})=>{
      await serve(page,orderPage);
      await page.goto(`/${locale}/checkout/${ORDER}`);
      await expect(page.getByRole('heading',{level:1})).toHaveText(w.title);
      const cards=page.locator('.checkout-order > *');
      const top=cards.first();
      await expect(top).toHaveClass(/checkout-summary/);
      await expect(top.locator('.bt-image-frame[data-image-state="ready"] img')).toHaveAttribute('src','/demo/watches/seiko-5.jpg');
      await expect(top.locator('.bt-badge')).toHaveText(w.state);
      await expect(top.getByText(w.total,{exact:true})).toBeVisible();
      await expect(top.locator('[data-deadline]')).toHaveText(w.deadline);

      // The history and details card comes last, folded shut.
      await expect(cards.last()).toHaveClass(/checkout-more/);
      for(const label of [w.history,w.details]){
        const trigger=page.getByRole('button',{name:label,exact:true});
        await expect(trigger).toHaveAttribute('aria-expanded','false');
        const region=page.locator(`#${await trigger.getAttribute('aria-controls')}`);
        await expect(region).toHaveAttribute('aria-hidden','true');
        expect((await region.boundingBox())?.height??0).toBeLessThanOrEqual(1);
      }

      // No id and no version is written on the cards above Details.
      for(const card of await cards.all()){
        if(await card.evaluate(node=>node.classList.contains('checkout-more')))continue;
        const text=await card.innerText();
        expect(text).not.toContain(ORDER);
        expect(text).not.toContain(WATCH);
        expect(text).not.toContain(w.version);
        expect(text).not.toMatch(/revision/i);
      }
    });

    test('a care job order with no public watch page is named by its kind',async({page})=>{
      const job={...order,order_kind:'service_job',state:'paid_held',total_minor:18000};
      await serve(page,{
        [`GET ${orders}/orders`]:()=>({body:{items:[job]}}),
        [detail]:()=>({body:{order:job,history:[]}}),
        [`GET ${orders}/receipts`]:()=>({body:{items:[{order_id:ORDER,listing_id:LISTING,buying:true,total_minor:18000,paid_at:NOW.toISOString()}]}}),
        [`GET ${api}/catalog/v1/discovery/watches/${LISTING}`]:()=>({status:404,body:{error:{code:'not_found',request_id:'support-test'}}}),
      });
      for(const path of ['orders','receipts']){
        await page.goto(`/${locale}/${path}`);
        await expect(page.locator('.orders-row').getByRole('heading',{level:2})).toHaveText(w.job);
      }
      await page.goto(`/${locale}/checkout/${ORDER}`);
      await expect(page.locator('.checkout-summary').getByRole('heading',{name:w.job,exact:true})).toBeVisible();
    });

    test('the folded sections open from the keyboard and keep focus on their button',async({page})=>{
      await serve(page,orderPage);
      await page.goto(`/${locale}/checkout/${ORDER}`);
      const details=page.getByRole('button',{name:w.details,exact:true});
      await details.focus();
      await page.keyboard.press('Enter');
      await expect(details).toHaveAttribute('aria-expanded','true');
      await expect(details).toBeFocused();
      const region=page.locator(`#${await details.getAttribute('aria-controls')}`);
      // The buyer copies the reference for support and never has to read it.
      await expect(region.getByRole('button',{name:w.copy,exact:true})).toBeVisible();
      await expect(region.getByText(ORDER)).toHaveCount(0);
      await expect(region.getByText(WATCH)).toHaveCount(0);
      await expect(region.getByText(w.version)).toHaveCount(0);
      await page.keyboard.press('Space');
      await expect(details).toHaveAttribute('aria-expanded','false');
      await expect(details).toBeFocused();
      await expect(region).toHaveAttribute('aria-hidden','true');

      const historyButton=page.getByRole('button',{name:w.history,exact:true});
      await historyButton.click();
      const entries=page.locator(`#${await historyButton.getAttribute('aria-controls')} li`);
      await expect(entries).toHaveCount(2);
    });

    test('Details copies the reservation reference without writing it out',async({page})=>{
      await page.addInitScript(()=>{
        const written:string[]=[];
        Object.assign(window,{written});
        Object.defineProperty(navigator,'clipboard',{value:{writeText:async(value:string)=>{written.push(value);}}});
      });
      await serve(page,orderPage);
      await page.goto(`/${locale}/checkout/${ORDER}`);
      const details=page.getByRole('button',{name:w.details,exact:true});
      await details.click();
      const region=page.locator(`#${await details.getAttribute('aria-controls')}`);
      await region.getByRole('button',{name:w.copy,exact:true}).click();
      await expect(region.getByRole('status')).toHaveText(w.copied);
      expect(await page.evaluate(()=>(window as unknown as {written:string[]}).written)).toEqual([ORDER]);
      await expect(region.getByText(ORDER)).toHaveCount(0);
    });

    test('a copy the browser refuses writes the reference out',async({page})=>{
      await page.addInitScript(()=>{Object.defineProperty(navigator,'clipboard',{value:{writeText:()=>Promise.reject(new Error('denied'))}});});
      await serve(page,orderPage);
      await page.goto(`/${locale}/checkout/${ORDER}`);
      const details=page.getByRole('button',{name:w.details,exact:true});
      await details.click();
      const region=page.locator(`#${await details.getAttribute('aria-controls')}`);
      await region.getByRole('button',{name:w.copy,exact:true}).click();
      const alert=region.getByRole('alert');
      await expect(alert).toContainText(w.refused);
      await expect(alert).toContainText(ORDER);
    });

    test('loading and a failed read keep the top card in its place',async({page})=>{
      let release=()=>{};
      const held=new Promise<void>(resolve=>{release=resolve;});
      let answer:Answer={body:{order,history},wait:held};
      await serve(page,{...orderPage,[detail]:()=>answer});
      await page.goto(`/${locale}/checkout/${ORDER}`);
      const waiting=page.locator('.checkout-summary').getByRole('status',{name:w.loading});
      await expect(waiting).toBeVisible();
      const before=await page.locator('.checkout-summary').boundingBox();
      release();
      await expect(page.getByRole('heading',{level:1})).toHaveText(w.title);
      const after=await page.locator('.checkout-summary').boundingBox();
      expect([after!.x,after!.y,after!.width]).toEqual([before!.x,before!.y,before!.width]);

      answer={status:503,body:{error:{code:'unavailable',request_id:'support-test'}}};
      await page.reload();
      await expect(page.getByRole('heading',{name:w.failed})).toBeVisible();
      await expect(page.getByRole('button',{name:w.retry})).toBeVisible();
      await expect(page.locator('.checkout-order')).toHaveCount(0);
      answer={body:{order,history}};
      await page.getByRole('button',{name:w.retry}).click();
      await expect(page.getByRole('heading',{level:1})).toHaveText(w.title);
    });
  });
}
