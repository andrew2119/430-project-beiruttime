import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import buyEn from '../../../features/buy-now/en.json';
import buyAr from '../../../features/buy-now/ar.json';

/*
 * A running auction's watch page shows no Buy Now block and no auction result
 * block. A fixed-price watch keeps its Buy Now block. The result block appears
 * once the auction closes while the watch page still mounts its action blocks,
 * which it does while the watch's public record still reads available; whether
 * the page keeps those blocks after that record changes is not covered here.
 */

const NOW=new Date('2026-11-28T10:00:00Z');
const api='/api/web/v1';
const BUYER='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const WATCH='7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',AUCTION='8b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e';
const PHOTO=`${api}/catalog/v1/listings/${WATCH}/photos/front/detail`;
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==','base64');
const watch=(sale_mode:'auction'|'fixed')=>({id:WATCH,revision:1,title:'Omega Speedmaster Professional Moonwatch',brand:'Omega',model:'Speedmaster',location:'Beirut',price:{amount:'200.00',currency:'USD'},sale_mode,sale_state:'available',thumbnail:null,published_at:'2026-11-01T00:00:00Z',ends_at:sale_mode==='auction'?'2026-11-30T18:00:00Z':null,demo:false,description:'',condition:'Very good',included_items:[],modified:false,modified_parts:[],photos:[{id:'front',url:PHOTO,alt:'Front of the watch'}],media_state:'available',seller:{display_name:'Test Seller',kind:'private',completed_sales:null,joined_at:null},assurance:{kind:'private_inspection',status:'unavailable'},history:null});
const lot={id:AUCTION,listing_id:WATCH,currency:'USD',opening_minor:20000,current_minor:20000,next_minimum_minor:21000,increment_bands:[{from_minor:0,step_minor:1000}],starts_at:'2026-11-27T10:00:00Z',ends_at:'2026-11-30T18:00:00Z',server_time:NOW.toISOString(),revision:1,accepted_sequence:1,rules_version:'fixed-end.v2',extension_policy:'never',high_value_minor:1000000,reserve_set:false,leader:null,status:'live',mode:'bidding'};
const snapshot={auction_id:AUCTION,listing_id:WATCH,revision:1,last_sequence:1,current_price:{amount:'200.00',currency:'USD'},opening_price:{amount:'200.00',currency:'USD'},server_time:NOW.toISOString(),starts_at:'2026-11-27T10:00:00Z',ends_at:'2026-11-30T18:00:00Z',end_version:1,status:'open',bids:[{sequence:1,bidder_label:'Bidder A19F',amount:{amount:'200.00',currency:'USD'},accepted_at:'2026-11-28T09:00:00Z'}],history_truncated:false};

type State={sale:'auction'|'fixed';closed:boolean;undecided?:boolean};
/** Answers the watch page's own requests from `state` and counts the Buy Now reads; anything else is an outage. */
async function serve(page:Page,state:State){
 const seen={availability:0};
 await page.clock.setFixedTime(NOW);
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
  const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  const lots=state.sale==='fixed'?[]:[state.closed?{...lot,status:'ended',mode:'closed_no_sale',revision:2}:lot];
  if(path===PHOTO)return route.fulfill({contentType:'image/png',body:PNG});
  if(key===`POST ${api}/identity/v1/accounts/refresh`)return json(session);
  if(key===`GET ${api}/catalog/v1/discovery/watches/${WATCH}`)return json(watch(state.sale));
  if(key===`GET ${api}/catalog/v1/discovery/watches/${WATCH}/auction`)return json(state.sale==='auction'?{state:'available',snapshot}:{state:'not_started',snapshot:null});
  if(key===`GET ${api}/catalog/v1/discovery/watches`)return json({items:[],next_cursor:null,server_time:NOW.toISOString()});
  if(key===`GET ${api}/auction/v2/auctions`||key===`GET ${api}/auction/v1/auctions`)return json({items:lots});
  if(key===`GET ${api}/auction/v1/my-bids`)return json({items:[],next_cursor:null});
  if(key===`GET ${api}/auction/v2/auctions/${AUCTION}/my-prebid`)return json({operation:null});
  if(key===`GET ${api}/auction/v1/auctions/${AUCTION}/fixed-end-result`)return json({status:state.undecided?'not_closed':'closed'});
  if(key===`GET ${api}/auction/v1/auctions/${AUCTION}/my-fixed-end-result`)return json({won:false,order_id:null});
  if(key===`GET ${api}/orders/v1/listings/${WATCH}/availability`){seen.availability++;return json({status:'available',sale_mode:'fixed',listing_id:WATCH});}
  return json({error:{code:'unavailable',request_id:'blocks-test'}},503);
 });
 return seen;
}

for(const {locale,theme} of PREFERENCES){
 const buy=locale==='ar'?buyAr:buyEn,result=locale==='ar'?'نتيجة المزاد':'Auction result',closed=locale==='ar'?'أُغلق المزاد':'Auction closed';
 test(`shows a running auction without Buy Now or result blocks, then the result once it closes, in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const state:State={sale:'auction',closed:false};
  const seen=await serve(page,state);
  // The result block reads the first version of the auction list; wait for that answer before looking for the block.
  const asked=page.waitForResponse(response=>new URL(response.url()).pathname===`${api}/auction/v1/auctions`);
  await page.goto(`/${locale}/watches/${WATCH}`);
  await asked;
  await expect(page.locator('.live-auction-stats')).toBeVisible();
  await expect(page.locator('.auction-bid-panel')).toBeVisible();
  await expect(page.locator('.checkout-slot')).toHaveCount(0);
  await expect(page.getByText(result,{exact:true})).toHaveCount(0);
  await expect(page.getByText(buy.eyebrow,{exact:true})).toHaveCount(0);
  expect(seen.availability,'an auction never asks about Buy Now').toBe(0);
  state.closed=true;
  const block=page.locator('.checkout-slot');
  await expect(block.getByRole('heading',{name:result})).toBeVisible({timeout:15000});
  await expect(block.getByText(closed,{exact:true})).toBeVisible();
  await expect(block).toHaveCount(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'nothing runs off the side').toBe(true);
 });

 test(`shows no result block for an ended auction until it has closed, in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const state:State={sale:'auction',closed:true,undecided:true};
  await serve(page,state);
  const asked=page.waitForResponse(response=>new URL(response.url()).pathname===`${api}/auction/v1/auctions/${AUCTION}/fixed-end-result`);
  await page.goto(`/${locale}/watches/${WATCH}`);
  await asked;
  await expect(page.locator('.live-auction-stats')).toBeVisible();
  await expect(page.getByRole('heading',{name:result})).toHaveCount(0);
  await expect(page.locator('.checkout-slot')).toHaveCount(0);
  state.undecided=false;
  const block=page.locator('.checkout-slot');
  await expect(block.getByRole('heading',{name:result})).toBeVisible({timeout:15000});
  await expect(block.getByText(closed,{exact:true})).toBeVisible();
 });

 test(`keeps Buy Now on a fixed-price watch in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,{sale:'fixed',closed:false});
  await page.goto(`/${locale}/watches/${WATCH}`);
  const block=page.locator('.checkout-slot');
  await expect(block.getByRole('link',{name:buy.title})).toHaveAttribute('href',`/${locale}/checkout?listing_id=${WATCH}`);
  await expect(block).toHaveCount(1);
  await expect(block).toContainText(buy.eyebrow);
  await expect(page.getByText(result,{exact:true})).toHaveCount(0);
 });
}
