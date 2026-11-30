import {expect,test,type Page,type TestInfo} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import en from '../../../features/auction-management/en.json';
import ar from '../../../features/auction-management/ar.json';
import discoveryEn from '../../../features/discovery/en.json';
import discoveryAr from '../../../features/discovery/ar.json';

/*
 * Design rows 1.14 and 1.18 on the page they name: the auction's bid history is
 * a growing list and the auction's state is a status word.
 * - The latest three bids always show. "Show all bids (N)" under them opens the
 *   rest in a fixed-height area with its own scroll, so the card never stretches.
 * - The auction's state is a dot and a word in the status colour, with no pill.
 */

const NOW=new Date('2026-11-28T10:00:00Z');
const api='/api/web/v1';
const BUYER='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const WATCH='7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',AUCTION='8b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e';
const PHOTO=`${api}/catalog/v1/listings/${WATCH}/photos/front/detail`;
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==','base64');
const watch={id:WATCH,revision:1,title:'Omega Speedmaster Professional Moonwatch',brand:'Omega',model:'Speedmaster',location:'Beirut',price:{amount:'200.00',currency:'USD'},sale_mode:'auction',sale_state:'available',thumbnail:null,published_at:'2026-11-01T00:00:00Z',ends_at:'2026-11-30T18:00:00Z',demo:false,description:'',condition:'Very good',included_items:[],modified:false,modified_parts:[],photos:[{id:'front',url:PHOTO,alt:'Front of the watch'}],media_state:'available',seller:{display_name:'Test Seller',kind:'private',completed_sales:null,joined_at:null},assurance:{kind:'private_inspection',status:'unavailable'},history:null};
const COUNT=12;
const LABELS=['Bidder A19F','Bidder C3E0','Bidder 7C2D'];
// Twelve bids, ten dollars apart, four minutes apart; the buyer's own are marked.
const BIDS=Array.from({length:COUNT},(_,index)=>({sequence:index+1,bidder_label:LABELS[index%3],amount:{amount:`${200+index*10}.00`,currency:'USD'},accepted_at:new Date(Date.parse('2026-11-28T09:00:00Z')+index*240_000).toISOString()}));
const TOP=BIDS[COUNT-1],TOP_MINOR=Math.round(Number(TOP.amount.amount)*100);
const lot={id:AUCTION,listing_id:WATCH,currency:'USD',opening_minor:20000,current_minor:TOP_MINOR,next_minimum_minor:TOP_MINOR+1000,increment_bands:[{from_minor:0,step_minor:1000}],starts_at:'2026-11-27T10:00:00Z',ends_at:'2026-11-30T18:00:00Z',server_time:NOW.toISOString(),revision:1,accepted_sequence:COUNT,rules_version:'fixed-end.v2',extension_policy:'never',high_value_minor:1000000,reserve_set:false,leader:null,status:'live',mode:'bidding'};
const snapshot={auction_id:AUCTION,listing_id:WATCH,revision:1,last_sequence:COUNT,current_price:TOP.amount,opening_price:{amount:'200.00',currency:'USD'},server_time:NOW.toISOString(),starts_at:'2026-11-27T10:00:00Z',ends_at:'2026-11-30T18:00:00Z',end_version:1,status:'open',bids:BIDS,history_truncated:false};

/** Answers the watch page's own requests for a signed-in buyer who leads; anything else is an outage. */
async function serve(page:Page){
 await page.clock.setFixedTime(NOW);
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
  const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(path===PHOTO)return route.fulfill({contentType:'image/png',body:PNG});
  if(key===`POST ${api}/identity/v1/accounts/refresh`)return json(session);
  if(key===`GET ${api}/catalog/v1/discovery/watches/${WATCH}`)return json(watch);
  if(key===`GET ${api}/catalog/v1/discovery/watches/${WATCH}/auction`)return json({state:'available',snapshot});
  if(key===`GET ${api}/catalog/v1/discovery/watches`)return json({items:[],next_cursor:null,server_time:NOW.toISOString()});
  if(key===`GET ${api}/auction/v2/auctions`||key===`GET ${api}/auction/v1/auctions`)return json({items:[lot]});
  if(key===`GET ${api}/auction/v1/my-bids`)return json({items:[{auction_id:AUCTION,listing_id:WATCH,my_status:'leading',leader:TOP.bidder_label,current_price_minor:TOP_MINOR,currency:'USD'}],next_cursor:null});
  if(key===`GET ${api}/auction/v2/auctions/${AUCTION}/my-prebid`)return json({operation:null});
  return json({error:{code:'unavailable',request_id:'growing-status-test'}},503);
 });
}

/**
 * One picture of the auction card at the width under review, with nothing wider than the screen.
 * The page scrolls inside its own frame, so a whole-page picture would hold only the first screen;
 * the card itself is pictured instead, state word and history together.
 * On a phone the open card is taller than the screen, so the window is made tall for the picture
 * alone (same width, so the same layout) and the card sits in its middle, clear of the header and tabs.
 */
async function picture(page:Page,info:TestInfo,name:string){
 await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
 const screen=page.viewportSize()!,card=page.locator('.live-auction');
 await page.setViewportSize({width:screen.width,height:3000});
 await card.evaluate(node=>node.scrollIntoView({block:'center'}));
 await card.screenshot({path:info.outputPath(`${name}.png`),animations:'disabled'});
 await page.setViewportSize(screen);
}
const WIDTHS=[1440,390] as const;
const size=(width:number)=>({width,height:width===390?844:900});

for(const {locale,theme} of PREFERENCES)for(const width of WIDTHS){
 const t=locale==='ar'?ar:en,discovery=locale==='ar'?discoveryAr:discoveryEn,tag=`${locale}-${theme}-${width}`;
 test(`the bid history grows inside the card and the auction state is a word in ${locale} ${theme} at ${width}`,async({page,context,baseURL},info)=>{
  await page.setViewportSize(size(width));
  await chooseTheme(context,baseURL!,theme);
  await serve(page);
  await page.goto(`/${locale}/watches/${WATCH}`);
  const live=page.locator('.live-auction'),history=live.locator('.live-auction-history');
  const list=history.locator('.bt-growing-list'),rows=history.locator('.live-auction-history-row');

  // The auction's state: a dot and a word, no pill.
  const state=live.locator('.live-auction-stats .bt-status-word');
  await expect(state).toHaveText(discovery.open);
  await expect(state).toHaveAttribute('data-hue','green');
  await expect(live.locator('.live-auction-stats .bt-badge'),'no pill for the auction state').toHaveCount(0);
  expect(await state.evaluate(node=>getComputedStyle(node).backgroundColor),'the word sits on the card itself').toBe('rgba(0, 0, 0, 0)');

  // The latest three show, newest first; the rest wait folded shut.
  await expect(rows).toHaveCount(COUNT);
  const shown=list.locator(':scope > .bt-growing-list-entries .live-auction-history-row');
  await expect(shown).toHaveCount(3);
  for(const [index,sequence] of [12,11,10].entries())await expect(shown.nth(index)).toHaveAttribute('data-sequence',String(sequence));
  const fold=list.locator('.bt-growing-list-fold'),more=list.locator('.bt-growing-list-more');
  await expect(fold).toHaveAttribute('inert','');
  const showAll=t.showAllBids.replace('{count}',String(COUNT).replace(/[0-9]/g,digit=>locale==='ar'?'٠١٢٣٤٥٦٧٨٩'[Number(digit)]:digit));
  await expect(more).toHaveText(showAll);
  await expect(more).toHaveAttribute('aria-expanded','false');
  await picture(page,info,`d2-growing-status-closed-${tag}`);

  // "Show all" opens the other nine inside a fixed-height area with its own scroll.
  const cardBefore=(await live.boundingBox())!.height;
  await more.click();
  await expect(more).toHaveText(t.showLatestBids);
  await expect(more).toHaveAttribute('aria-expanded','true');
  await expect(fold).not.toHaveAttribute('inert','');
  const rest=fold.locator('.bt-growing-list-rest');
  await expect(rest.locator('.live-auction-history-row')).toHaveCount(COUNT-3);
  await expect(rest.locator('.live-auction-history-row').first()).toHaveAttribute('data-sequence','9');
  await expect.poll(()=>rest.evaluate(node=>node.scrollHeight>node.clientHeight),'the rest scrolls inside its own area').toBe(true);
  const area=await rest.evaluate(node=>({height:node.getBoundingClientRect().height,max:parseFloat(getComputedStyle(node).maxBlockSize)}));
  expect(area.height,'the area stops at its fixed height').toBeLessThanOrEqual(area.max+1);
  await expect.poll(async()=>Math.round((await live.boundingBox())!.height-cardBefore),'the card grows by the area only').toBeLessThanOrEqual(Math.ceil(area.max)+64);
  await picture(page,info,`d2-growing-status-open-${tag}`);

  // "Show the latest bids only" folds it shut again.
  await more.click();
  await expect(more).toHaveText(showAll);
  await expect(fold).toHaveAttribute('inert','');
 });
}
