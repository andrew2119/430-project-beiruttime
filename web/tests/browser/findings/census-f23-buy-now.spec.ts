import {expect,test,type Page,type Request,type TestInfo} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * Census F23, Buy Now: a buyer reserves one fixed-price watch, an auction watch
 * offers no Buy Now, and a seller may cancel only while nobody has bid.
 * Pictures at desktop and phone width in both languages and themes.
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

/** A reference of any kind must never reach the screen. */
const REFERENCE=/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
/** One picture at the width under review, with nothing wider than the screen. */
async function picture(page:Page,info:TestInfo,name:string){
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  expect(await page.locator('main').innerText(),'no reference is shown').not.toMatch(REFERENCE);
  await page.screenshot({path:info.outputPath(`${name}.png`),fullPage:true,animations:'disabled'});
}
const WIDTHS=[1440,390] as const;
const size=(width:number)=>({width,height:width===390?844:900});

const words={
  en:{review:'See the total with fees',terms:'I accept this total of 226.60 USD. Fees are not refundable.',reserve:'Reserve this watch',
    reserved:'Seiko 5 Automatic is reserved for you. Pay by Sun 29 Nov, 4:50 AM (Beirut).',pay:'Pay now'},
  ar:{review:'اعرض المجموع مع الرسوم',terms:'أوافق على هذا المجموع البالغ ٢٢٦٫٦٠ دولار أمريكي. الرسوم غير قابلة للاسترداد.',reserve:'احجز هذه الساعة',
    reserved:'Seiko 5 Automatic محجوزة لك. ادفع بحلول الأحد ٢٩ نوفمبر، ٤:٥٠ ص (بيروت).',pay:'ادفع الآن'},
} as const;
const MISSING={"en": "This watch cannot be bought at a fixed price right now.", "ar": "لا يمكن شراء هذه الساعة بسعر ثابت الآن."} as const;
const SELLER={"en": {"cancelAction": "Cancel auction", "endAction": "End auction now"}, "ar": {"cancelAction": "إلغاء المزاد", "endAction": "إنهاء المزاد الآن"}} as const;
const AUCTION_ONLY={"en": "This watch is not sold at a fixed price, so Buy Now is not offered.", "ar": "هذه الساعة لا تُباع بسعر ثابت، لذلك لا يتوفر الشراء الفوري."} as const;
const ACTION={en:'Buy now',ar:'اشترِ الآن'} as const;
const detail={...watch,description:'',condition:'Very good',included_items:[],modified:false,modified_parts:[],photos:[{id:'front',url:'/demo/watches/seiko-5.jpg',alt:'Seiko 5 Automatic from the front'}],media_state:'available',seller:{display_name:'Test Seller',kind:'private',completed_sales:null,joined_at:null},assurance:{kind:'private_inspection',status:'unavailable'},history:null};
const bidding=()=>({auction_id:LOTS[0],listing_id:LISTING,revision:1,last_sequence:1,current_price:{amount:'240.00',currency:'USD'},opening_price:{amount:'200.00',currency:'USD'},server_time:NOW.toISOString(),starts_at:at(-2),ends_at:at(46),end_version:1,status:'open',bids:[{sequence:1,bidder_label:'Bidder A19F',amount:{amount:'240.00',currency:'USD'},accepted_at:at(-1)}],history_truncated:false});
const watchPage=(mode:'fixed'|'auction'):Answers=>{
  const lots=()=>({body:{items:mode==='auction'?[lot(LOTS[0],1)]:[]}});
  return {
    [`GET ${api}/catalog/v1/discovery/watches/${LISTING}`]:()=>({body:{...detail,sale_mode:mode,ends_at:mode==='auction'?at(46):null}}),
    [`GET ${api}/catalog/v1/discovery/watches/${LISTING}/auction`]:()=>({body:mode==='auction'?{state:'available',snapshot:bidding()}:{state:'not_started',snapshot:null}}),
    [`GET ${api}/catalog/v1/discovery/watches`]:()=>({body:{items:[],next_cursor:null,server_time:NOW.toISOString()}}),
    [`GET ${api}/auction/v1/auctions`]:lots,
    [`GET ${api}/auction/v2/auctions`]:lots,
    [`GET ${api}/auction/v1/my-bids`]:()=>({body:{items:[],next_cursor:null}}),
    [`GET ${api}/auction/v2/auctions/${LOTS[0]}/my-prebid`]:()=>({body:{operation:null}}),
    [`GET ${api}/auction/v1/auctions/${LOTS[0]}/fixed-end-result`]:()=>({body:{status:'not_closed'}}),
    [`GET ${api}/auction/v2/auctions/${LOTS[0]}/policy`]:()=>({body:policy(LOTS[0])}),
    [`GET ${orders}/listings/${LISTING}/availability`]:()=>({body:{status:'available',sale_mode:mode,listing_id:LISTING}}),
  };
};
const policyRoot=`${api}/auction/v2`;
const LOTS=['2c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f','3d4e5f6a-7b8c-4d9e-8f1a-2b3c4d5e6f7a'] as const;
const seller={...session,principal:{...session.principal,roles:['seller'],permissions:['identity.listings.publish']}};
const lot=(id:string,bids:number)=>({id,listing_id:LISTING,currency:'USD',opening_minor:20000,current_minor:bids?24000:0,next_minimum_minor:bids?25000:20000,increment_bands:[{from_minor:0,step_minor:1000}],starts_at:at(-2),ends_at:at(46),server_time:NOW.toISOString(),revision:1,accepted_sequence:bids,rules_version:'fixed-end.v2',extension_policy:'none.v1',high_value_minor:1000000,reserve_set:false,leader:null,status:'live',mode:'bidding',reserve_minor:null});
const policy=(id:string)=>({policy_version:'fixed-end.v2',auction_id:id,revision:1,end_version:1,current_ends_at:at(46),server_time:NOW.toISOString(),frozen:false,reserve_set:false,mode:'bidding',schedule_state:'live'});

for(const {locale,theme} of PREFERENCES)for(const width of WIDTHS){
  const w=words[locale],tag=`${locale}-${theme}-${width}`;
  test.describe(`${locale} ${theme} at ${width}`,()=>{
    test.beforeEach(async({page,context:browser,baseURL})=>{await page.setViewportSize(size(width));await chooseTheme(browser,baseURL!,theme);});

    test('a buyer reserves one fixed-price watch',async({page},info)=>{
      let mine:unknown[]=[],listed:unknown[]=[];
      const commands:unknown[]=[];
      await serve(page,{
        ...watchPage('fixed'),
        [`GET ${orders}/orders`]:()=>({body:{items:mine}}),
        [`GET ${orders}/me/reservations`]:()=>({body:{items:listed,next_cursor:null}}),
        [`GET ${orders}/checkout-context`]:()=>({body:context}),
        [`POST ${api}/pricing/v1/quotes`]:()=>({body:quote}),
        [`POST ${api}/pricing/v1/quotes/${quote.id}/review`]:()=>({body:{...quote,reviewed_at:NOW.toISOString()}}),
        [`POST ${orders}/exact-reservations`]:request=>{
          commands.push(request.postDataJSON());
          mine=[order];
          listed=[{reservation_id:ORDER,listing_id:LISTING,buyer_id:BUYER,state:'awaiting_notification',total_minor:22660,currency:'USD',revision:1,expires_at:null,is_demo:true}];
          return {body:{id:'reserve-1',request_id:'request-1',status:'succeeded',resource_id:ORDER,order}};
        },
      });
      await page.goto(`/${locale}/watches/${LISTING}`);
      const buy=page.locator('.checkout-slot').getByRole('link',{name:ACTION[locale],exact:true});
      await expect(buy).toHaveAttribute('href',`/${locale}/checkout?listing_id=${LISTING}`);
      await picture(page,info,`census-f23-watch-${tag}`);
      await buy.click();
      // The reservations list has answered, and is empty, before anything is reserved.
      const list=page.locator('.checkout-reservations');
      await expect(list).toBeVisible();
      await expect(list.locator('.checkout-wait')).toHaveCount(0);
      await expect(list.getByRole('article')).toHaveCount(0);
      await page.getByRole('button',{name:w.review}).click();
      await expect(page.getByRole('checkbox',{name:w.terms,exact:true})).toBeVisible();
      await picture(page,info,`census-f23-total-${tag}`);
      await page.getByRole('checkbox',{name:w.terms,exact:true}).check();
      await page.getByRole('button',{name:w.reserve}).click();
      const outcome=page.locator('.checkout-panel').first().getByRole('status').filter({hasText:w.reserved});
      await expect(outcome.getByRole('link',{name:w.pay,exact:true})).toHaveAttribute('href',`/${locale}/checkout/${ORDER}`);
      await expect(list.getByRole('article')).toHaveCount(1);
      expect(commands,'one reservation, for the watch and total that were reviewed').toEqual([{watch_id:WATCH,quote_id:quote.id,expected_revision:2}]);
      await picture(page,info,`census-f23-reserved-${tag}`);
    });

    test('an auction watch offers no Buy Now',async({page},info)=>{
      await serve(page,{
        ...watchPage('auction'),
        [`GET ${orders}/orders`]:()=>({body:{items:[]}}),
        [`GET ${orders}/me/reservations`]:()=>({body:{items:[],next_cursor:null}}),
        [`GET ${orders}/checkout-context`]:()=>({body:{...context,watch:{...context.watch,sale_mode:'auction'}}}),
      });
      await page.goto(`/${locale}/watches/${LISTING}`);
      await expect(page.getByRole('heading',{level:1})).toBeVisible();
      await expect(page.locator('.checkout-slot').getByText(AUCTION_ONLY[locale],{exact:true})).toBeVisible();
      await expect(page.getByRole('link',{name:ACTION[locale],exact:true})).toHaveCount(0);
      await picture(page,info,`census-f23-auction-watch-${tag}`);
      await page.goto(`/${locale}/checkout?listing_id=${LISTING}`);
      await expect(page.getByText(MISSING[locale],{exact:true})).toBeVisible();
      await expect(page.getByRole('button',{name:w.review})).toHaveCount(0);
      await expect(page.getByRole('button',{name:w.reserve})).toHaveCount(0);
      await picture(page,info,`census-f23-auction-${tag}`);
    });

    test('a seller may cancel only while nobody has bid',async({page},info)=>{
      const answers:Answers={
        [`GET ${api}/auction/v1/seller/auctions`]:()=>({body:{items:[lot(LOTS[0],0),lot(LOTS[1],3)]}}),
        [`GET ${api}/catalog/v1/discovery/watches/${LISTING}`]:()=>({body:watch}),
      };
      LOTS.forEach((id,index)=>{
        answers[`GET ${policyRoot}/auctions/${id}/policy`]=()=>({body:policy(id)});
        answers[`GET ${policyRoot}/seller/auctions/${id}/policy`]=()=>({body:{...policy(id),reserve_met:true,cancellation_eligible:index===0}});
      });
      await serve(page,answers);
      // The shared answers sign a buyer in; this page signs the seller in instead.
      await page.route('**/identity/v1/accounts/refresh',route=>route.fulfill({contentType:'application/json',body:JSON.stringify(seller)}));
      await page.goto(`/${locale}/seller/auctions`);
      const panels=page.locator('.auction-policy-panel');
      await expect(panels).toHaveCount(2);
      await expect(panels.nth(0).getByRole('button',{name:SELLER[locale].cancelAction,exact:true})).toBeVisible();
      await expect(panels.nth(0).getByRole('button',{name:SELLER[locale].endAction,exact:true})).toBeVisible();
      // A panel carries its class only once its policy has answered, so both are loaded here.
      await expect(panels.nth(1).getByRole('button',{name:SELLER[locale].cancelAction,exact:true})).toHaveCount(0);
      await expect(panels.nth(1).getByRole('button',{name:SELLER[locale].endAction,exact:true})).toHaveCount(0);
      for(const [index,name] of ['no-bid','after-bid'].entries()){
        await panels.nth(index).screenshot({path:info.outputPath(`census-f23-seller-${name}-${tag}.png`),animations:'disabled'});
      }
    });
  });
}
