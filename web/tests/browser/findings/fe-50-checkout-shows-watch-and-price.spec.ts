import {expect,test,type Page,type Request} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * FE-50: checkout opened from a watch shows that watch at once.
 * The photo, name and listing price show without a click, and the one action
 * reads "See the total with fees".
 */

const NOW=new Date('2026-11-28T02:50:00Z');
const BUYER='5b0f3c1e-2a4d-4e6f-8a9b-0c1d2e3f4a5b',LISTING='9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',WATCH='1f2e3d4c-5b6a-4978-8a6b-5c4d3e2f1a0b';
const api='/api/web/v1',orders=`${api}/orders/v1`;
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const watch={id:LISTING,revision:1,title:'Seiko 5 Automatic',brand:'Seiko',model:'5 Automatic',location:'Beirut',price:{amount:'220.00',currency:'USD'},sale_mode:'fixed',sale_state:'available',thumbnail:{id:'photo-1',url:'/demo/watches/seiko-5.jpg',alt:'Seiko 5 Automatic from the front'},published_at:'2026-11-01T00:00:00Z',ends_at:null,demo:true,description:'',condition:'',included_items:[],modified:false,modified_parts:[],photos:[]};
const context={listing:{id:LISTING,revision:1,physical_watch_id:WATCH,is_demo:true,facts:{brand:'Seiko',model:'5 Automatic',currency:'USD',price_minor:22000}},watch:{watch_id:WATCH,listing_id:LISTING,revision:2,status:'available',sale_mode:'fixed'}};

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
  en:{selected:'Your watch',listPrice:'Listing price',price:'220.00 USD',review:'See the total with fees',sample:'This is a demo watch. No real money moves.'},
  ar:{selected:'ساعتك',listPrice:'سعر العرض',price:'٢٢٠٫٠٠ دولار أمريكي',review:'اعرض المجموع مع الرسوم',sample:'هذه ساعة تجريبية. لا تُنقل أموال حقيقية.'},
} as const;

for(const {locale,theme} of PREFERENCES){
  const w=words[locale];
  test.describe(`${locale} ${theme}`,()=>{
    test.beforeEach(async({context:browser,baseURL})=>{await chooseTheme(browser,baseURL!,theme);});

    test('the watch, its photo and its price show without a click',async({page})=>{
      const quotes:string[]=[];
      await serve(page,{
        [`GET ${orders}/orders`]:()=>({body:{items:[]}}),
        [`GET ${orders}/me/reservations`]:()=>({body:{items:[],next_cursor:null}}),
        [`GET ${orders}/checkout-context`]:request=>{expect(new URL(request.url()).searchParams.get('listing_id')).toBe(LISTING);return {body:context};},
        [`GET ${api}/catalog/v1/discovery/watches/${LISTING}`]:()=>({body:watch}),
        [`POST ${api}/pricing/v1/quotes`]:request=>{quotes.push(request.url());return {status:503,body:{error:{code:'unavailable',request_id:'support-test'}}};},
      });
      await page.goto(`/${locale}/checkout?listing_id=${LISTING}`);
      const panel=page.locator('.checkout-panel').first();
      await expect(panel.getByRole('heading',{level:2})).toHaveText(w.selected);
      await expect(panel.locator('.bt-image-frame[data-image-state="ready"] img')).toHaveAttribute('src','/demo/watches/seiko-5.jpg');
      await expect(panel.getByRole('img',{name:'Seiko 5 Automatic from the front'})).toBeVisible();
      await expect(panel.getByRole('heading',{level:3,name:'Seiko 5 Automatic'})).toBeVisible();
      const line=panel.locator('.checkout-line').filter({hasText:w.listPrice});
      await expect(line.locator('.bt-number')).toHaveText(w.price);
      await expect(panel.getByText(w.sample,{exact:true})).toBeVisible();

      const review=panel.getByRole('button',{name:w.review});
      await expect(review).toBeVisible();
      await expect(review).toBeEnabled();
      await expect(panel.locator('.bt-placeholder:visible')).toHaveCount(0);
      expect(quotes,'no price is fetched until the buyer asks').toEqual([]);
    });
  });
}
