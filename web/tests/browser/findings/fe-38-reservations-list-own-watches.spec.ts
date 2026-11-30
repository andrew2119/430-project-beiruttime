import {expect,test,type Page,type Request} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * FE-38: Reservations lists each of the buyer's reservations by its watch.
 * Each row shows the photo, the watch name, the state with its pay-by date, the
 * total and Pay now, and never a raw id. Opening checkout for a watch the buyer
 * already reserved says so and links to it instead of calling it unavailable.
 */

const NOW=new Date('2026-11-28T02:50:00Z');
const at=(hours:number)=>new Date(NOW.getTime()+hours*3_600_000).toISOString();
const BUYER='5b0f3c1e-2a4d-4e6f-8a9b-0c1d2e3f4a5b',ORDER='0e7c3f5a-6b1d-4c8e-9a2f-1d3b5c7e9f01',LISTING='9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',WATCH='1f2e3d4c-5b6a-4978-8a6b-5c4d3e2f1a0b';
const api='/api/web/v1',orders=`${api}/orders/v1`;
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const order={id:ORDER,watch_id:WATCH,listing_id:LISTING,quote_id:'quote-1',is_demo:true,buyer_id:BUYER,seller_id:'seller-1',organization_id:null,state:'awaiting_payment',revision:3,currency:'USD',total_minor:22660,deadline:at(24),notified_at:NOW.toISOString(),initiation_extended_until:null,payment_method:'card',payment_authority:false};
const watch={id:LISTING,revision:1,title:'Seiko 5 Automatic',brand:'Seiko',model:'5 Automatic',location:'Beirut',price:{amount:'220.00',currency:'USD'},sale_mode:'fixed',sale_state:'reserved',thumbnail:{id:'photo-1',url:'/demo/watches/seiko-5.jpg',alt:'Seiko 5 Automatic from the front'},published_at:'2026-11-01T00:00:00Z',ends_at:null,demo:true,description:'',condition:'',included_items:[],modified:false,modified_parts:[],photos:[]};
const reservation=(index=0,state='awaiting_payment')=>({reservation_id:index?`0e7c3f5a-6b1d-4c8e-9a2f-${String(index).padStart(12,'0')}`:ORDER,listing_id:LISTING,buyer_id:BUYER,state,total_minor:22660,currency:'USD',revision:3,expires_at:at(24),is_demo:true});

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
const list=`GET ${orders}/me/reservations`;
const base:Answers={
  [`GET ${orders}/orders`]:()=>({body:{items:[]}}),
  [`GET ${api}/catalog/v1/discovery/watches/${LISTING}`]:()=>({body:watch}),
};

const words={
  en:{orders:'Reservations',state:'Awaiting payment',checking:'Checking payment',payBy:'Held until Sun 29 Nov, 4:50 AM (Beirut)',total:'226.60 USD',pay:'Pay now',view:'View reservation',more:'Show more',
    none:'No reservations yet',failed:'Your reservations could not load.',retry:'Try again',loading:'Loading…',yours:'You reserved this watch.',open:'Open your reservation',
    missing:'This watch cannot be bought at a fixed price right now.',review:'See the total with fees'},
  ar:{orders:'الحجوزات',state:'بانتظار الدفع',checking:'جارٍ التحقق من الدفع',payBy:'محجوزة حتى الأحد ٢٩ نوفمبر، ٤:٥٠ ص (بيروت)',total:'٢٢٦٫٦٠ دولار أمريكي',pay:'ادفع الآن',view:'اعرض الحجز',more:'اعرض المزيد',
    none:'لا حجوزات بعد',failed:'تعذّر تحميل حجوزاتك.',retry:'حاول مرة أخرى',loading:'جارٍ التحميل…',yours:'لقد حجزت هذه الساعة.',open:'افتح حجزك',
    missing:'لا يمكن شراء هذه الساعة بسعر ثابت الآن.',review:'اعرض المجموع مع الرسوم'},
} as const;
const rawId=/[0-9a-f]{8}-[0-9a-f]{4}-|reservation_id|listing_id/i;

for(const {locale,theme} of PREFERENCES){
  const w=words[locale];
  test.describe(`${locale} ${theme}`,()=>{
    test.beforeEach(async({context,baseURL})=>{await chooseTheme(context,baseURL!,theme);});

    test('each reservation is named by its watch and never by an id',async({page})=>{
      await serve(page,{...base,[list]:()=>({body:{items:[reservation()],next_cursor:null}})});
      await page.goto(`/${locale}/checkout`);
      const row=page.locator('.checkout-reservation');
      await expect(row).toHaveCount(1);
      await expect(row.locator('.bt-image-frame[data-image-state="ready"] img')).toHaveAttribute('src','/demo/watches/seiko-5.jpg');
      await expect(row.getByRole('heading',{name:'Seiko 5 Automatic'})).toBeVisible();
      await expect(row.locator('.bt-badge')).toHaveText(w.state);
      await expect(row.getByText(w.payBy,{exact:true})).toBeVisible();
      await expect(row.getByText(w.total,{exact:true})).toBeVisible();
      const pay=row.getByRole('link',{name:`${w.pay}: Seiko 5 Automatic`});
      await expect(pay).toHaveText(w.pay);
      await expect(pay).toHaveAttribute('href',`/${locale}/checkout/${ORDER}`);
      expect(await page.locator('.checkout-reservations').innerText()).not.toMatch(rawId);
    });

    test('one read per open, a window past twenty rows, and the state follows the payment',async({page})=>{
      const reads:string[]=[];
      let stage:'unpaid'|'checking'|'paid'='unpaid';
      await serve(page,{...base,[list]:request=>{
        const cursor=new URL(request.url()).searchParams.get('cursor');
        reads.push(cursor??'first');
        if(stage==='paid')return {body:{items:[],next_cursor:null}};
        if(stage==='checking')return {body:{items:[reservation(0,'payment_unknown')],next_cursor:null}};
        return cursor?{body:{items:[21,22,23].map(index=>reservation(index)),next_cursor:null}}:{body:{items:Array.from({length:20},(_,index)=>reservation(index)),next_cursor:'window-2'}};
      }});
      await page.goto(`/${locale}/checkout`);
      const rows=page.locator('.checkout-reservation');
      await expect(rows).toHaveCount(20);
      await page.waitForLoadState('networkidle');
      expect(reads).toEqual(['first']);

      await page.getByRole('button',{name:w.more}).click();
      await expect(rows).toHaveCount(23);
      await expect(page.getByRole('button',{name:w.more})).toHaveCount(0);
      expect(reads).toEqual(['first','window-2']);

      // A started payment shows as being checked the next time Reservations opens.
      stage='checking';
      await page.goto(`/${locale}/checkout`);
      await expect(rows).toHaveCount(1);
      await expect(rows.locator('.bt-badge')).toHaveText(w.checking);
      await expect(rows.getByRole('link',{name:`${w.view}: Seiko 5 Automatic`})).toBeVisible();

      // Once the payment lands the reservation leaves the list.
      stage='paid';
      await page.goto(`/${locale}/checkout`);
      await expect(page.locator('.checkout-reservations').getByRole('heading',{name:w.none})).toBeVisible();
      await expect(rows).toHaveCount(0);
      expect(reads).toEqual(['first','window-2','first','first']);
    });

    test('loading, empty and error keep the card where the list will be',async({page})=>{
      let release=()=>{};
      const held=new Promise<void>(resolve=>{release=resolve;});
      let answer:Answer={body:{items:[reservation()],next_cursor:null},wait:held};
      await serve(page,{...base,[list]:()=>answer});
      await page.goto(`/${locale}/checkout`);
      const card=page.locator('.checkout-reservations');
      await expect(card.getByRole('status',{name:w.loading})).toBeVisible();
      const loading=await card.boundingBox();
      release();
      await expect(card.locator('.checkout-reservation')).toHaveCount(1);
      const loaded=await card.boundingBox();
      expect([loaded!.x,loaded!.y,loaded!.width]).toEqual([loading!.x,loading!.y,loading!.width]);
      await expect(card.getByRole('heading',{level:2})).toHaveText(w.orders);

      answer={body:{items:[],next_cursor:null}};
      await page.reload();
      await expect(card.getByRole('heading',{name:w.none})).toBeVisible();
      await expect(card.getByRole('link',{name:locale==='ar'?'تصفّح الساعات':'Browse watches'})).toBeVisible();
      expect((await card.boundingBox())!.width).toBe(loaded!.width);

      answer={status:503,body:{error:{code:'unavailable',request_id:'support-test'}}};
      await page.reload();
      await expect(card.getByRole('heading',{name:w.failed})).toBeVisible();
      const retry=card.getByRole('button',{name:w.retry});
      await expect(retry).toBeVisible();
      expect((await card.boundingBox())!.width).toBe(loaded!.width);
      answer={body:{items:[reservation()],next_cursor:null}};
      await retry.click();
      await expect(card.locator('.checkout-reservation')).toHaveCount(1);
    });

    test('a watch the buyer already reserved links to the reservation instead of calling it unavailable',async({page})=>{
      await serve(page,{...base,
        [`GET ${orders}/orders`]:()=>({body:{items:[order]}}),
        [`GET ${orders}/checkout-context`]:()=>({body:{listing:{id:LISTING,revision:1,physical_watch_id:WATCH,is_demo:true,facts:{brand:'Seiko',model:'5 Automatic',currency:'USD',price_minor:22000}},watch:{watch_id:WATCH,listing_id:LISTING,revision:2,status:'reserved',sale_mode:'fixed'}}}),
        [list]:()=>({body:{items:[reservation()],next_cursor:null}}),
      });
      await page.goto(`/${locale}/checkout?listing_id=${LISTING}`);
      const panel=page.locator('.checkout-panel').first();
      await expect(panel.getByRole('status').filter({hasText:w.yours})).toBeVisible();
      await expect(panel.getByRole('link',{name:w.open})).toHaveAttribute('href',`/${locale}/checkout/${ORDER}`);
      await expect(panel.getByText(w.missing)).toHaveCount(0);
      await expect(panel.getByRole('button',{name:w.review})).toHaveCount(0);
    });
  });
}
