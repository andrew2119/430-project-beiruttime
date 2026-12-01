import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import en from '../../../features/proxy-bid/en.json';
import ar from '../../../features/proxy-bid/ar.json';
import discoveryEn from '../../../features/discovery/en.json';
import discoveryAr from '../../../features/discovery/ar.json';

/*
 * The buyer's own auction page opens with the watch photo and name, the current
 * bid, the time left and the buyer's maximum (or a plain line that a saved
 * amount cannot be shown yet), ahead of the history and the maximum form. The
 * watch page links to it for a signed-in buyer. The page also holds its place
 * while it loads, says plainly when it cannot load, and says when nobody has bid.
 */

const NOW=new Date('2026-11-28T10:00:00Z');
const api='/api/web/v1';
const BUYER='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const WATCH='7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',AUCTION='8b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e',QUOTE='9c3d4e5f-6a7b-4c8d-8e9f-1a2b3c4d5e6f';
const PHOTO=`${api}/catalog/v1/listings/${WATCH}/photos/front/detail`;
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==','base64');
const watch={id:WATCH,revision:1,title:'Omega Speedmaster Professional Moonwatch',brand:'Omega',model:'Speedmaster',location:'Beirut',price:{amount:'200.00',currency:'USD'},sale_mode:'auction',sale_state:'available',thumbnail:null,published_at:'2026-11-01T00:00:00Z',ends_at:'2026-11-30T18:00:00Z',demo:false,description:'',condition:'Very good',included_items:[],modified:false,modified_parts:[],photos:[{id:'front',url:PHOTO,alt:'Front of the watch'}],media_state:'available',seller:{display_name:'Test Seller',kind:'private',completed_sales:null,joined_at:null},assurance:{kind:'private_inspection',status:'unavailable'},history:null};
const lot={id:AUCTION,listing_id:WATCH,currency:'USD',opening_minor:20000,current_minor:21000,next_minimum_minor:22000,increment_bands:[{from_minor:0,step_minor:1000}],starts_at:'2026-11-27T10:00:00Z',ends_at:'2026-11-30T18:00:00Z',server_time:NOW.toISOString(),revision:1,accepted_sequence:1,rules_version:'fixed-end.v2',extension_policy:'never',high_value_minor:1000000,reserve_set:false,leader:null,status:'live',mode:'bidding'};
const snapshot={auction_id:AUCTION,listing_id:WATCH,revision:1,last_sequence:1,current_price:{amount:'210.00',currency:'USD'},opening_price:{amount:'200.00',currency:'USD'},server_time:NOW.toISOString(),starts_at:'2026-11-27T10:00:00Z',ends_at:'2026-11-30T18:00:00Z',end_version:1,status:'open',bids:[{sequence:1,bidder_label:'Bidder A19F',amount:{amount:'210.00',currency:'USD'},accepted_at:'2026-11-28T09:00:00Z'}],history_truncated:false};

type QuoteBody={subject_id:string;subject_revision:number;price_minor:number};
const quote=({subject_id,subject_revision,price_minor}:QuoteBody)=>{
 const fee=price_minor*3/100,commission=price_minor*5/100;
 return {id:QUOTE,owner_id:BUYER,subject_id,subject_revision,purpose:'bid',currency:'USD',price_minor,schedule_id:'usd-v2',source:'sample',source_verified:false,sample:true,minor_unit_exponent:2,revision:1,rounding:'half_up',fx:null,commission_basis:'price_excluding_buyer_fee_shipping_tax',buyer_fee_minor:fee,seller_commission_minor:commission,seller_net_minor:price_minor-commission,shipping_minor:0,tax_minor:0,payable_minor:price_minor+fee,created_at:NOW.toISOString(),expires_at:'2026-11-28T10:10:00Z',reviewed_at:null,policy:{buyer_fee_bps:300,seller_commission_bps:500,shipping:'sample_zero',tax:'sample_zero',fx:'not_applied',currency_exponents:{USD:2,LBP:2}}};
};

/** Answers the auction pages' own requests, for a signed-in buyer or a guest; anything else is an outage. */
async function serve(page:Page,signedIn=true){
 let asked:QuoteBody={subject_id:AUCTION,subject_revision:1,price_minor:0};
 await page.clock.setFixedTime(NOW);
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
  const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(path===PHOTO)return route.fulfill({contentType:'image/png',body:PNG});
  if(key===`POST ${api}/identity/v1/accounts/refresh`)return signedIn?json(session):json({error:{code:'unauthenticated',request_id:'head-test'}},401);
  if(key===`GET ${api}/catalog/v1/discovery/watches/${WATCH}`)return json(watch);
  if(key===`GET ${api}/catalog/v1/discovery/watches/${WATCH}/auction`)return json({state:'available',snapshot});
  if(key===`GET ${api}/catalog/v1/discovery/watches`)return json({items:[],next_cursor:null,server_time:NOW.toISOString()});
  if(key===`GET ${api}/auction/v2/auctions`||key===`GET ${api}/auction/v1/auctions`)return json({items:[lot]});
  if(signedIn&&key===`GET ${api}/auction/v1/my-bids`)return json({items:[],next_cursor:null});
  if(signedIn&&key===`GET ${api}/auction/v2/auctions/${AUCTION}/my-prebid`)return json({operation:null});
  if(signedIn&&key===`POST ${api}/pricing/v1/quotes`){asked=request.postDataJSON() as QuoteBody;return json(quote(asked));}
  if(signedIn&&key===`POST ${api}/pricing/v1/quotes/${QUOTE}/review`)return json({...quote(asked),reviewed_at:'2026-11-28T10:00:01Z'});
  if(signedIn&&key===`POST ${api}/auction/v1/auctions/${AUCTION}/maximum`)return json({operation_id:'operation-1',status:'succeeded',code:'accepted',auction_id:AUCTION,revision:1,accepted_sequence:1,current_minor:21000,server_time:NOW.toISOString()});
  return json({error:{code:'unavailable',request_id:'head-test'}},503);
 });
}
/** The prices these pages write, as a buyer reads them in each language. */
const PRICE={
 en:{'210':'210.00 USD','300':'300.00 USD'},
 ar:{'210':'٢١٠٫٠٠ USD','300':'٣٠٠٫٠٠ USD'},
} as const;
/** How the shared back control reads aloud on this page. */
const BACK={en:'Back to my buying',ar:'العودة إلى مشترياتي'} as const;
const fits=(page:Page)=>page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1);
async function saveMaximum(page:Page,copy:typeof en){
 const field=page.locator('.proxy-panel input');
 await field.fill('300');
 await field.press('Enter');
 await expect(page.getByRole('button',{name:copy.setMaximum})).toBeFocused();
 await page.keyboard.press('Enter');
}

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en,discovery=locale==='ar'?discoveryAr:discoveryEn;
 test(`opens the buyer’s auction page with the watch, price, time left and maximum in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page);
  await page.goto(`/${locale}/buyer/auctions/${WATCH}`);
  const head=page.locator('.buyer-activity');
  await expect(head.getByRole('heading',{name:watch.title})).toBeVisible();
  await expect(head.getByRole('img',{name:'Front of the watch'})).toBeVisible();
  await expect(head.locator('.discovery-photo')).toHaveAttribute('data-photo-state','ready');
  await expect(head.locator('p.buyer-note')).toHaveText(`${watch.brand} · ${watch.model}`);
  await expect(head.getByText(t.headMaximumUnknown,{exact:true})).toBeVisible();
  await expect(head.getByRole('link',{name:t.viewWatch})).toHaveAttribute('href',`/${locale}/watches/${WATCH}`);
  const live=page.locator('.live-auction'),stats=live.locator('.live-auction-stats');
  await expect(stats.getByText(discovery.currentPrice,{exact:true})).toBeVisible();
  await expect(stats.locator('strong').first()).toHaveText(PRICE[locale]['210']);
  // From the fixed moment to the end is 56 hours; the countdown keeps running on the page's own timer.
  // The countdown uses the same digits as the price beside it.
  await expect(stats.locator('strong').nth(1)).toHaveText(locale==='ar'?/٥[٥٦]:[٠-٩]{2}:[٠-٩]{2}/:/5[56]:\d\d:\d\d/);
  await expect(page.locator('.proxy-panel input')).toBeVisible();
  const ordered=await head.evaluate(node=>['.live-auction','.proxy-panel'].every(selector=>{
   const later=document.querySelector(selector);
   return Boolean(later&&node.compareDocumentPosition(later)&Node.DOCUMENT_POSITION_FOLLOWING);
  }));
  expect(ordered,'the watch comes first').toBe(true);
  await saveMaximum(page,t);
  await expect(head.getByText(t.headMaximum.replace('{amount}',PRICE[locale]['300']),{exact:true})).toBeVisible();
  await expect(head.getByText(t.headMaximumUnknown,{exact:true})).toHaveCount(0);
  expect(await fits(page),'nothing runs off the side').toBe(true);
 });

 test(`goes back to My buying with the shared back control in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page);
  await page.goto(`/${locale}/buyer/auctions/${WATCH}`);
  // In main: while the page streams, React keeps a hidden copy outside main until it reveals it.
  const lead=page.locator('main .bt-page-header .hx-lead'),back=lead.locator('a.bt-back-control');
  // The same back control as Settings, the watch page and the listing editor: an arrow and the place, read aloud as "Back to" it.
  await expect(back).toHaveText(t.workspace);
  await expect(back).toHaveAccessibleName(BACK[locale]);
  await expect(back).toHaveAttribute('href',`/${locale}/buyer`);
  await expect(lead.getByRole('link'),'one way back, not a second button beside it').toHaveCount(1);
  await back.click();
  await expect(page).toHaveURL(new RegExp(`/${locale}/buyer$`));
 });

 test(`links the watch page to the buyer’s auction page in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page);
  await page.goto(`/${locale}/watches/${WATCH}`);
  const link=page.getByRole('link',{name:t.openAuctionPage});
  await expect(link).toHaveAttribute('href',`/${locale}/buyer/auctions/${WATCH}`);
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/${locale}/buyer/auctions/${WATCH}$`));
  await expect(page.locator('.buyer-activity').getByRole('heading',{name:watch.title})).toBeVisible();
 });

 test(`shows the auction page loading, failed and with no bids yet in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page);
  // The watch and its live auction wait, then fail, then answer with an auction nobody has bid on.
  let release=()=>{};const held=new Promise<void>(resolve=>{release=resolve;});
  let failing=true;
  await page.route(url=>url.pathname.startsWith(`${api}/catalog/v1/discovery/watches/${WATCH}`),async route=>{
   await held;
   if(failing)return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:{code:'unavailable',request_id:'head-test'}})});
   if(!new URL(route.request().url()).pathname.endsWith('/auction'))return route.fallback();
   return route.fulfill({contentType:'application/json',body:JSON.stringify({state:'available',snapshot:{...snapshot,last_sequence:0,bids:[],current_price:{amount:'0.00',currency:'USD'}}})});
  });
  await page.goto(`/${locale}/buyer/auctions/${WATCH}`);
  const head=page.locator('.buyer-activity'),live=page.locator('.live-auction'),status=live.locator('.live-auction-heading [role=status]');
  await expect(head.getByRole('status',{name:t.watchLoading})).toBeVisible();
  await expect(status).toHaveText(discovery.connecting);
  expect(await fits(page),'nothing runs off the side').toBe(true);
  release();
  await expect(head.getByRole('alert')).toContainText(t.watchUnavailable);
  await expect(status).toHaveText(discovery.reconnecting);
  await expect(live.getByText(discovery.auctionUnavailable,{exact:true})).toBeVisible();
  expect(await fits(page),'nothing runs off the side').toBe(true);
  failing=false;
  await head.getByRole('button',{name:t.retry}).click();
  await expect(head.getByRole('heading',{name:watch.title})).toBeVisible();
  await expect(live.getByText(discovery.noBids,{exact:true})).toBeVisible({timeout:15000});
  await expect(live.locator('.live-auction-history-row')).toHaveCount(0);
  expect(await fits(page),'nothing runs off the side').toBe(true);
 });

 test(`names the watch to a guest without a maximum line in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,false);
  await page.goto(`/${locale}/buyer/auctions/${WATCH}`);
  const head=page.locator('.buyer-activity');
  await expect(head.getByRole('heading',{name:watch.title})).toBeVisible();
  await expect(page.locator('.proxy-panel').getByText(t.signIn,{exact:true})).toBeVisible();
  await expect(head.locator('strong')).toHaveCount(0);
  expect(await fits(page),'nothing runs off the side').toBe(true);
 });
}
