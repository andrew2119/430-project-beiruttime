import {expect,test,type Locator,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import en from '../../../features/auction-management/en.json';
import ar from '../../../features/auction-management/ar.json';

/*
 * An auction shows one bid history: newest first, in Beirut time with a label
 * that says so, one price format, the buyer's own rows marked, no bid numbers
 * (so no gaps in numbering), a live announcement that names a new price, and the
 * latest window once the history is longer than one read. The watch's own record
 * is a separate section under its own name.
 */

const NOW=new Date('2026-11-28T10:00:00Z');
const api='/api/web/v1';
const BUYER='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const WATCH='7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',AUCTION='8b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e';
const PHOTO=`${api}/catalog/v1/listings/${WATCH}/photos/front/detail`;
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==','base64');
const watch={id:WATCH,revision:1,title:'Omega Speedmaster Professional Moonwatch',brand:'Omega',model:'Speedmaster',location:'Beirut',price:{amount:'200.00',currency:'USD'},sale_mode:'auction',sale_state:'available',thumbnail:null,published_at:'2026-11-01T00:00:00Z',ends_at:'2026-11-30T18:00:00Z',demo:false,description:'',condition:'Very good',included_items:[],modified:false,modified_parts:[],photos:[{id:'front',url:PHOTO,alt:'Front of the watch'}],media_state:'available',seller:{display_name:'Test Seller',kind:'private',completed_sales:null,joined_at:null},assurance:{kind:'private_inspection',status:'unavailable'},history:null};
const lot={id:AUCTION,listing_id:WATCH,currency:'USD',opening_minor:20000,current_minor:22000,next_minimum_minor:23000,increment_bands:[{from_minor:0,step_minor:1000}],starts_at:'2026-11-27T10:00:00Z',ends_at:'2026-11-30T18:00:00Z',server_time:NOW.toISOString(),revision:1,accepted_sequence:9,rules_version:'fixed-end.v2',extension_policy:'never',high_value_minor:1000000,reserve_set:false,leader:null,status:'live',mode:'bidding'};
const bid=(sequence:number,bidder_label:string,amount:string,accepted_at='2026-11-28T09:00:00Z')=>({sequence,bidder_label,amount:{amount,currency:'USD'},accepted_at});
// Sequences with gaps, out of order, as the server may answer them.
const BIDS=[bid(5,'Bidder C3E0','210.00','2026-11-28T08:30:00Z'),bid(9,'Bidder A19F','220.00','2026-11-28T09:15:42Z'),bid(2,'Bidder 7C2D','200.00','2026-11-28T08:00:05Z')];
const snapshot=(change:Record<string,unknown>={})=>({auction_id:AUCTION,listing_id:WATCH,revision:1,last_sequence:9,current_price:{amount:'220.00',currency:'USD'},opening_price:{amount:'200.00',currency:'USD'},server_time:NOW.toISOString(),starts_at:'2026-11-27T10:00:00Z',ends_at:'2026-11-30T18:00:00Z',end_version:1,status:'open',bids:BIDS,history_truncated:false,...change});

type State={snapshot:ReturnType<typeof snapshot>};
/** Answers both auction pages' own requests for a signed-in buyer who leads; anything else is an outage. */
async function serve(page:Page,state:State){
 await page.clock.setFixedTime(NOW);
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
  const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(path===PHOTO)return route.fulfill({contentType:'image/png',body:PNG});
  if(key===`POST ${api}/identity/v1/accounts/refresh`)return json(session);
  if(key===`GET ${api}/catalog/v1/discovery/watches/${WATCH}`)return json(watch);
  if(key===`GET ${api}/catalog/v1/discovery/watches/${WATCH}/auction`)return json({state:'available',snapshot:state.snapshot});
  if(key===`GET ${api}/catalog/v1/discovery/watches`)return json({items:[],next_cursor:null,server_time:NOW.toISOString()});
  if(key===`GET ${api}/auction/v2/auctions`||key===`GET ${api}/auction/v1/auctions`)return json({items:[lot]});
  if(key===`GET ${api}/auction/v1/my-bids`)return json({items:[{auction_id:AUCTION,listing_id:WATCH,my_status:'leading',leader:'Bidder A19F',current_price_minor:22000,currency:'USD'}],next_cursor:null});
  if(key===`GET ${api}/auction/v2/auctions/${AUCTION}/my-prebid`)return json({operation:null});
  return json({error:{code:'unavailable',request_id:'history-test'}},503);
 });
}
/** The prices these pages write, as a buyer reads them in each language. */
const PRICE:Record<'en'|'ar',Record<string,string>>={
 en:{'200.00':'200.00 USD','210.00':'210.00 USD','220.00':'220.00 USD','220':'220.00 USD','4300.5':'4,300.50 USD'},
 ar:{'200.00':'٢٠٠٫٠٠ USD','210.00':'٢١٠٫٠٠ USD','220.00':'٢٢٠٫٠٠ USD','220':'٢٢٠٫٠٠ USD','4300.5':'٤٬٣٠٠٫٥٠ USD'},
};
/** A moment on the Beirut clock, to the second, as the browser writes it. */
const beirut=(page:Page,locale:string,value:string)=>page.evaluate(({locale,value})=>new Intl.DateTimeFormat(locale==='ar'?'ar-LB':'en-US',{timeZone:'Asia/Beirut',calendar:'gregory',numberingSystem:locale==='ar'?'arab':'latn',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',second:'2-digit'}).format(new Date(value)),{locale,value});
const fits=(page:Page)=>page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1);
/** A price as it reads: plain text, or the name of the rolling digits once they draw it (their digit columns hold every numeral). */
const figure=(price:Locator)=>price.evaluate(el=>el.querySelector('number-flow-react')?.getAttribute('aria-label')??el.textContent);

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en;
 for(const route of [`watches/${WATCH}`,`buyer/auctions/${WATCH}`]){
  test(`shows one history, newest first and unnumbered, on /${route.split('/')[0]} in ${locale} ${theme}`,async({page,context,baseURL},info)=>{
   await chooseTheme(context,baseURL!,theme);
   await serve(page,{snapshot:snapshot()});
   await page.goto(`/${locale}/${route}`);
   const history=page.locator('.live-auction-history'),rows=history.locator('.live-auction-history-row');
   await expect(rows).toHaveCount(3);
   await expect(page.getByRole('heading',{name:t.bidHistory,exact:true}),'one bid history').toHaveCount(1);
   await expect(page.locator('.auction-history')).toHaveCount(0);
   await expect(history).toContainText(t.historyOrder);
   await expect(history).not.toContainText('#');
   const expected=[BIDS[1],BIDS[0],BIDS[2]];
   for(const [index,item] of expected.entries()){
    const row=rows.nth(index),own=item.bidder_label==='Bidder A19F';
    await expect(row).toHaveAttribute('data-sequence',String(item.sequence));
    await expect(row.locator(':scope > *'),'a name, a price and a time, with no bid number').toHaveCount(3);
    await expect(row.locator(':scope > span')).toHaveText(own?`${item.bidder_label} ${t.you}`:item.bidder_label);
    await expect(row.locator('strong')).toHaveText(PRICE[locale][item.amount.amount]);
    await expect(row.locator('time')).toHaveText(await beirut(page,locale,item.accepted_at));
    await expect(row.locator('time')).toHaveAttribute('datetime',item.accepted_at);
   }
   if(locale==='en')await expect(rows.first().locator('time'),'09:15:42 UTC is 11:15:42 in Beirut').toContainText(/Nov 28.*11:15:42/);
   await expect.poll(()=>figure(page.locator('.live-auction-stats strong').first())).toBe(PRICE[locale]['220']);
   if(route.startsWith('watches')){
    await expect.poll(()=>figure(page.locator('.auction-bid-panel .auction-price strong')),'the bid form writes prices the same way').toBe(PRICE[locale]['220']);
    await expect(page.getByRole('region',{name:t.recordHistory}),'the watch record is its own section').toContainText(t.recordUnavailable);
   }
   expect(await fits(page),'nothing runs off the side').toBe(true);
   // The live price, its bid form and the button sizes as a bidder sees them, in each language and theme.
   await page.screenshot({path:`test-results/shots/${info.project.name}/fe-41-${route.split('/')[0]}-${locale}-${theme}.png`,fullPage:true});
  });
 }

 test(`adds a new bid at the top and announces its price in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const state:State={snapshot:snapshot()};
  await serve(page,state);
  await page.goto(`/${locale}/watches/${WATCH}`);
  const rows=page.locator('.live-auction-history-row'),announcement=page.locator('.live-auction p.sr-only[role=status]');
  await expect(rows).toHaveCount(3);
  await expect(announcement,'bids already there are not news').toHaveText('');
  state.snapshot=snapshot({revision:2,last_sequence:12,current_price:{amount:'4300.5',currency:'USD'},bids:[bid(12,'Bidder C3E0','4300.5','2026-11-28T09:59:00Z'),...BIDS]});
  await expect(announcement).toHaveText(t.newBidAmount.replace('{amount}',PRICE[locale]['4300.5']),{timeout:10000});
  await expect(rows).toHaveCount(4);
  await expect(rows.first()).toHaveAttribute('data-sequence','12');
  await expect.poll(()=>figure(page.locator('.live-auction-stats strong').first())).toBe(PRICE[locale]['4300.5']);
 });

 test(`keeps the latest fifty rows as the window moves in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const latest=(from:number)=>Array.from({length:50},(_,index)=>bid(from+index,(from+index)%2?'Bidder C3E0':'Bidder 7C2D',`${200+from+index}.00`));
  const state:State={snapshot:snapshot({last_sequence:60,current_price:{amount:'260.00',currency:'USD'},bids:latest(11),history_truncated:true})};
  await serve(page,state);
  await page.goto(`/${locale}/watches/${WATCH}`);
  const history=page.locator('.live-auction-history'),rows=history.locator('.live-auction-history-row');
  await expect(rows).toHaveCount(50);
  await expect(rows.first()).toHaveAttribute('data-sequence','60');
  await expect(rows.last()).toHaveAttribute('data-sequence','11');
  await expect(history.getByText(t.historyLatest,{exact:true})).toBeVisible();
  state.snapshot=snapshot({revision:2,last_sequence:61,current_price:{amount:'261.00',currency:'USD'},bids:latest(12),history_truncated:true});
  await expect(rows.first()).toHaveAttribute('data-sequence','61',{timeout:10000});
  await expect(rows).toHaveCount(50);
  await expect(rows.last()).toHaveAttribute('data-sequence','12');
  expect(await fits(page),'nothing runs off the side').toBe(true);
 });
}
