import {expect,test,type Page} from '@playwright/test';
import bidsEn from '../../../features/auction-management/en.json';
import bidsAr from '../../../features/auction-management/ar.json';
import buyingEn from '../../../features/proxy-bid/en.json';
import buyingAr from '../../../features/proxy-bid/ar.json';

/*
 * A signed-in buyer sees who leads, the fixed end and the reserve on a running auction, saves a private
 * maximum, and finds their bids, reservations and finished auctions by watch name on one page, with the way
 * to pay for a watch they won.
 */

const NOW=new Date('2026-11-28T10:00:00Z');
const api='/api/web/v1';
const BUYER='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Rami Haddad'},
  principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const LIVE='7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',WON='1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const LOST='2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a',HELD='3e4f5a6b-7c8d-4e9f-8a1b-2c3d4e5f6a7b';
const AUCTION='8b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e',WON_AUCTION='9c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f',LOST_AUCTION='ad4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const PENDING='4f5a6b7c-8d9e-4f0a-9b2c-3d4e5f6a7b8c',PENDING_AUCTION='bf5a6b7c-8d9e-4f0a-9b1c-2d3e4f5a6b7c',UNREAD_AUCTION='c06b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d';
const ORDER='be5f6a7b-8c9d-4e0f-9a1b-2c3d4e5f6a7b',RESERVATION='cf6a7b8c-9d0e-4f1a-8b2c-3d4e5f6a7b8c',QUOTE='d07b8c9d-0e1f-4a2b-9c3d-4e5f6a7b8c9d';
const TITLES:Record<string,string>={[LIVE]:'Omega Speedmaster Professional Moonwatch',[WON]:'Tudor Black Bay Fifty-Eight',[LOST]:'Longines Legend Diver',[HELD]:'Seiko Presage Cocktail Time',['4f5a6b7c-8d9e-4f0a-9b2c-3d4e5f6a7b8c']:'Oris Aquis Date'};
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==','base64');
const photo=(id:string)=>`${api}/catalog/v1/listings/${id}/photos/front/detail`;
const watch=(id:string)=>({id,revision:1,title:TITLES[id],brand:TITLES[id]!.split(' ')[0],model:TITLES[id]!.split(' ')[1],location:'Beirut',price:{amount:'4300.00',currency:'USD'},sale_mode:'auction',sale_state:'available',thumbnail:null,
  published_at:'2026-11-01T00:00:00Z',ends_at:'2026-11-30T18:00:00Z',demo:false,description:'',condition:'Very good',included_items:[],modified:false,modified_parts:[],photos:[{id:'front',url:photo(id),alt:'Front of the watch'}],
  media_state:'available',seller:{display_name:'Maya Khoury',kind:'private',completed_sales:null,joined_at:null},assurance:{kind:'private_inspection',status:'unavailable'},history:null});
const lot={id:AUCTION,listing_id:LIVE,currency:'USD',opening_minor:400000,current_minor:430000,next_minimum_minor:440000,increment_bands:[{from_minor:0,step_minor:10000}],starts_at:'2026-11-27T10:00:00Z',ends_at:'2026-11-30T18:00:00Z',
  server_time:NOW.toISOString(),revision:2,accepted_sequence:2,rules_version:'fixed-end.v2',extension_policy:'never',high_value_minor:1000000,reserve_set:true,leader:'Bidder A19F',status:'live',mode:'bidding'};
const snapshot={auction_id:AUCTION,listing_id:LIVE,revision:2,last_sequence:2,current_price:{amount:'4300.00',currency:'USD'},opening_price:{amount:'4000.00',currency:'USD'},server_time:NOW.toISOString(),starts_at:lot.starts_at,ends_at:lot.ends_at,
  end_version:1,status:'open',bids:[{sequence:2,bidder_label:'Bidder A19F',amount:{amount:'4300.00',currency:'USD'},accepted_at:'2026-11-28T09:00:00Z'}],history_truncated:false};
const mine=(auction_id:string,listing_id:string,status:'live'|'ended',current:number,ends_at:string,my_status:'leading'|'outbid')=>({...lot,id:`bid-${auction_id}`,auction_id,listing_id,buyer_id:BUYER,status,current_minor:current,current_price_minor:current,ends_at,my_status,
  next_action:status==='live'?'review_bid':'auction_ended'});
const MINE=[mine(AUCTION,LIVE,'live',430000,lot.ends_at,'leading'),mine(WON_AUCTION,WON,'ended',365000,'2026-11-26T18:00:00Z','leading'),mine(LOST_AUCTION,LOST,'ended',210000,'2026-11-24T18:00:00Z','outbid'),
  mine(PENDING_AUCTION,PENDING,'ended',180000,'2026-11-23T18:00:00Z','leading'),mine(UNREAD_AUCTION,PENDING,'ended',150000,'2026-11-22T18:00:00Z','outbid')];
const workspace={version:1,as_of:NOW.toISOString(),final_results_available:false,
  bids:{state:'available',next_cursor:null,items:[{auction_id:AUCTION,listing_id:LIVE,status:'leading',current_price_minor:430000,currency:'USD',revision:2,ends_at:lot.ends_at,next_action:{kind:'view_auction',href:`/watches/${LIVE}`}}]},
  reservations:{state:'available',next_cursor:null,items:[{reservation_id:RESERVATION,listing_id:HELD,state:'awaiting_payment',total_minor:68000,currency:'USD',revision:1,expires_at:'2026-11-29T10:00:00Z',is_demo:false,
    next_action:{kind:'review_reservation',href:`/checkout/${RESERVATION}`},payment_available:false,delivery_available:false}]}};

type Asked={subject_id:string;subject_revision:number;price_minor:number};
const quote=({subject_id,subject_revision,price_minor}:Asked)=>{
 const fee=price_minor*3/100,commission=price_minor*5/100;
 return {id:QUOTE,owner_id:BUYER,subject_id,subject_revision,purpose:'bid',currency:'USD',price_minor,schedule_id:'usd-v2',source:'sample',source_verified:false,sample:true,minor_unit_exponent:2,revision:1,rounding:'half_up',fx:null,commission_basis:'price_excluding_buyer_fee_shipping_tax',buyer_fee_minor:fee,seller_commission_minor:commission,seller_net_minor:price_minor-commission,shipping_minor:0,tax_minor:0,payable_minor:price_minor+fee,created_at:NOW.toISOString(),expires_at:'2026-11-28T10:10:00Z',reviewed_at:null,policy:{buyer_fee_bps:300,seller_commission_bps:500,shipping:'sample_zero',tax:'sample_zero',fx:'not_applied',currency_exponents:{USD:2,LBP:2}}};
};

/** Answers the buyer's three pages; anything else is an outage. */
async function serve(page:Page){
  await page.clock.setFixedTime(NOW);
  let asked:Asked|undefined;
  await page.route('**/api/**',async route=>{
    const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
    const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
    const id=Object.keys(TITLES).find(item=>path===photo(item)||key===`GET ${api}/catalog/v1/discovery/watches/${item}`);
    if(id)return path===photo(id)?route.fulfill({contentType:'image/png',body:PNG}):json(watch(id));
    if(key===`POST ${api}/identity/v1/accounts/refresh`)return json(session);
    if(key===`GET ${api}/catalog/v1/discovery/watches/${LIVE}/auction`)return json({state:'available',snapshot});
    if(key===`GET ${api}/catalog/v1/discovery/watches`)return json({items:[],next_cursor:null,server_time:NOW.toISOString()});
    if(key===`GET ${api}/auction/v2/auctions`||key===`GET ${api}/auction/v1/auctions`)return json({items:[lot]});
    if(key===`GET ${api}/auction/v1/my-bids`)return json({items:MINE,next_cursor:null});
    if(key===`GET ${api}/auction/v2/auctions/${AUCTION}/my-prebid`)return json({operation:null});
    if(key===`GET ${api}/auction/v1/auctions/${WON_AUCTION}/my-fixed-end-result`)return json({status:'closed',won:true,order_id:ORDER});
    if(key===`GET ${api}/auction/v1/auctions/${LOST_AUCTION}/my-fixed-end-result`)return json({status:'closed',won:false,order_id:null});
    // Decided but not final: neither a win nor a loss is said. The last one cannot be read at all.
    if(key===`GET ${api}/auction/v1/auctions/${PENDING_AUCTION}/my-fixed-end-result`)return json({status:'allocation_pending',won:true,order_id:null});
    if(key===`GET ${api}/communications/v1/buyer-workspace`)return json(workspace);
    if(key===`POST ${api}/pricing/v1/quotes`){asked=request.postDataJSON() as Asked;return json(quote(asked));}
    if(key===`POST ${api}/pricing/v1/quotes/${QUOTE}/review`&&asked)return json({...quote(asked),reviewed_at:'2026-11-28T10:00:01Z'});
    return json({error:{code:'unavailable',request_id:'buyer-bidding-test'}},503);
  });
}

const fits=(page:Page)=>page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1);
const raw=/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-|\d{4}-\d\d-\d\dT/i;

for(const locale of ['en','ar'] as const){
  const bids=locale==='ar'?bidsAr:bidsEn,buying=locale==='ar'?buyingAr:buyingEn;
  for(const [size,viewport] of [['1440',{width:1440,height:900}],['390',{width:390,height:844}]] as const){
    test(`a buyer bids and follows their auctions in ${locale} at ${size}`,async({page},info)=>{
      await page.setViewportSize(viewport);
      await serve(page);
      const shot=(name:string)=>page.screenshot({path:`test-results/shots/${info.project.name}/buyer-${name}-${locale}-${size}.png`,fullPage:true});

      await page.goto(`/${locale}/watches/${LIVE}`);
      const panel=page.locator('.auction-bid-panel');
      await expect(page.getByText(bids.leading,{exact:true})).toBeVisible();
      await expect(page.getByText(bids.reserveMustMeet,{exact:true})).toBeVisible();
      await expect(panel).toContainText(/8:00|٨:٠٠/);
      await expect(panel.getByText(bids.you,{exact:true}),'the leading buyer is named as themselves').toBeVisible();
      expect(await fits(page),'nothing runs off the side').toBe(true);
      await shot('auction');

      await page.goto(`/${locale}/buyer/auctions/${LIVE}`);
      const maximum=page.locator('.proxy-panel'),field=maximum.locator('input');
      await field.fill('4800');
      await field.press('Enter');
      await expect(maximum.locator('.proxy-quote')).toBeVisible();
      expect(await fits(page),'nothing runs off the side').toBe(true);
      await shot('maximum');

      await page.goto(`/${locale}/buyer`);
      const buyer=page.locator('.buyer-workspace');
      for(const title of Object.values(TITLES))await expect(buyer.getByRole('heading',{name:title}).first()).toBeVisible();
      await expect(buyer.getByText(buying.leading,{exact:true})).toBeVisible();
      await expect(buyer.getByText(buying.resultWon,{exact:true})).toBeVisible();
      await expect(buyer.getByText(buying.resultLost,{exact:true})).toBeVisible();
      await expect(buyer.getByText(buying.resultWon,{exact:true})).toHaveCount(1);
      await expect(buyer.getByText(buying.resultPending,{exact:true})).toBeVisible();
      await expect(buyer.getByText(buying.resultUnread,{exact:true})).toBeVisible();
      await expect(buyer.getByRole('link',{name:buying.payWon})).toHaveAttribute('href',`/${locale}/checkout/${ORDER}`);
      if(locale==='en')await expect(buyer).toContainText('30 Nov 2026, 8:00 PM Beirut');
      await expect(buyer,'no internal references or raw times').not.toContainText(raw);
      expect(await fits(page),'nothing runs off the side').toBe(true);
      await shot('page');
    });
  }
}
