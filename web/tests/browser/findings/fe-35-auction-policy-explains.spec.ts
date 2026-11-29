import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import en from '../../../features/auction-policy/en.json';
import ar from '../../../features/auction-policy/ar.json';

/*
 * The auction policy page opens with one short explainer (how bidding works,
 * what a reserve means, that the end never extends, what happens when you win)
 * and a way to Help's article on auctions and offers. It lists only the
 * auctions open now, or says that none is open; the list holds its place while
 * it loads and offers Try again when it fails; a watch's name has a placeholder
 * while it loads; and the way to an earlier purchase's status shows only to the
 * buyer who made one, opening that auction's outcome alone.
 */

const NOW=new Date('2026-11-28T10:00:00Z');
const api='/api/web/v1';
const BUYER='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const OPEN='2b3c4d5e-6f70-4a81-9b2c-3d4e5f6a7b8c',CLOSED='3c4d5e6f-7081-4b92-8c3d-4e5f6a7b8c9d',LATER='4d5e6f70-8192-4ca3-9d4e-5f6a7b8c9d0e',HELD='5e6f7081-92a3-4db4-8e5f-6a7b8c9d0e1f',EDITING='708192a3-b4c5-4fd6-8a71-8c9d0e1f2a3b';
const names:Record<string,string>={[OPEN]:'Omega Speedmaster Professional Moonwatch',[CLOSED]:'Rolex Datejust 36',[LATER]:'Tudor Black Bay 58',[HELD]:'Cartier Santos Medium',[EDITING]:'Longines Spirit Zulu Time'};
const lot=(id:string,listing:string,status:'live'|'scheduled'|'ended',mode:string,reserve:boolean)=>({id,listing_id:listing,currency:'USD',opening_minor:100000,current_minor:150000,next_minimum_minor:160000,increment_bands:[],starts_at:'2026-11-27T10:00:00Z',ends_at:status==='scheduled'?'2026-12-02T18:00:00Z':status==='ended'?'2026-11-27T18:00:00Z':'2026-11-30T18:00:00Z',server_time:NOW.toISOString(),revision:1,accepted_sequence:1,rules_version:'fixed-end.v2',extension_policy:'never',high_value_minor:0,reserve_set:reserve,leader:null,status,mode});
const lots={items:[
 lot('auction-open',OPEN,'live','bidding',true),
 lot('auction-closed',CLOSED,'ended','closed_winner',false),
 lot('auction-later',LATER,'scheduled','bidding',false),
 lot('auction-held',HELD,'live','prebid_pending',false),
 lot('auction-editing',EDITING,'live','listing_edit_pending',false),
]};
const watch=(listing:string)=>({id:listing,revision:1,title:names[listing],brand:'',model:'',location:'Beirut',price:{amount:'1500.00',currency:'USD'},sale_mode:'auction',sale_state:'published',thumbnail:null,published_at:'2026-11-01T00:00:00Z',ends_at:null,demo:true,description:'',condition:'',included_items:[],modified:false,modified_parts:[],photos:[]});
const purchase={operation:{status:'pending',schedule_state:'ended_legacy_review',code:'legacy_review'}};

type Answer={status?:number;body:unknown};
/** Answers the page's own requests, signing the buyer in or leaving a guest signed out; anything else is an outage.
 *  Watch names wait for `names` to be released, so the placeholder can be seen; a purchase check named in `failOnce`
 *  answers 503 the first time. Returns the list reads it answered. */
async function serve(page:Page,{buyer,list,records,names:held,failOnce=new Set()}:{buyer:boolean;list:unknown;records?:Record<string,unknown>;names?:Promise<void>;failOnce?:Set<string>}){
 const reads:URL[]=[];
 await page.clock.setFixedTime(NOW);
 await page.route('**/api/**',async route=>{
  const request=route.request(),address=new URL(request.url()),path=address.pathname,key=`${request.method()} ${path}`;
  const listing=address.searchParams.get('listing_id');
  const record=path.match(/^\/api\/web\/v1\/auction\/v2\/auctions\/([^/]+)\/my-prebid$/)?.[1];
  const named=path.match(/^\/api\/web\/v1\/catalog\/v1\/discovery\/watches\/([^/]+)$/)?.[1];
  if(named&&held)await held;
  if(key===`GET ${api}/auction/v2/auctions`)reads.push(address);
  const failing=!!record&&failOnce.delete(decodeURIComponent(record));
  const answer:Answer=key===`POST ${api}/identity/v1/accounts/refresh`?buyer?{body:session}:{status:401,body:{error:{code:'unauthenticated',request_id:'policy-test'}}}
   :key===`GET ${api}/auction/v2/auctions`?{body:listing?{items:(list as typeof lots).items.filter(item=>item.listing_id===listing)}:list}
   :failing?{status:503,body:{error:{code:'unavailable',request_id:'policy-test'}}}
   :record&&buyer?{body:records?.[decodeURIComponent(record)]??{operation:null}}
   :named&&names[decodeURIComponent(named)]?{body:watch(decodeURIComponent(named))}
   :{status:503,body:{error:{code:'unavailable',request_id:'policy-test'}}};
  await route.fulfill({status:answer.status??200,contentType:'application/json',body:JSON.stringify(answer.body)});
 });
 return reads;
}

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en;
 test(`opens with the explainer, Help's article and only the open auctions in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  let release=()=>{};const held=new Promise<void>(resolve=>{release=resolve;});
  await serve(page,{buyer:false,list:lots,names:held});
  await page.goto(`/${locale}/auction-policy`);
  const explainer=page.getByRole('heading',{level:2,name:t.howTitle});
  await expect(explainer).toBeVisible();
  for(const line of [t.howBid,t.howReserve,t.howEnd,t.howWin])await expect(page.getByText(line,{exact:true})).toBeVisible();
  const help=page.getByRole('link',{name:t.helpLink});
  await expect(help).toHaveAttribute('href',`/${locale}/help#help-auction`);
  expect(await help.evaluate((link,heading)=>!!(link.compareDocumentPosition(heading as Node)&Node.DOCUMENT_POSITION_FOLLOWING),await explainer.elementHandle()),'Help sits above the explainer').toBe(true);

  const open=page.getByRole('region',{name:t.openTitle});
  const cards=open.locator('.bt-card');
  await expect(cards).toHaveCount(1);
  const card=cards.first();
  await expect(card.locator('h3 .bt-skeleton'),'a placeholder holds the name while it loads').toBeVisible();
  await expect(card.locator('h3')).toContainText(t.nameLoading);
  release();
  await expect(card.getByRole('heading',{level:3})).toHaveText(names[OPEN]);
  await expect(card.locator('h3 .bt-skeleton')).toHaveCount(0);
  await expect(card).toContainText(t.reserveYes);
  await expect(card.locator('time')).toHaveAttribute('datetime','2026-11-30T18:00:00Z');
  await expect(card.getByRole('link',{name:t.public})).toHaveAttribute('href',`/${locale}/watches/${OPEN}`);
  for(const shut of [CLOSED,LATER,HELD,EDITING])await expect(page.getByText(names[shut])).toHaveCount(0);
  await expect(page.getByRole('link',{name:t.purchaseStatus}),'a guest has no earlier purchases to open').toHaveCount(0);
  await expect(page.getByText(t.earlierTitle)).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'nothing runs off the side').toBe(true);
 });

 test(`says when no auction is open in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,{buyer:false,list:{items:lots.items.filter(item=>item.listing_id!==OPEN)}});
  await page.goto(`/${locale}/auction-policy`);
  await expect(page.getByRole('heading',{name:t.empty})).toBeVisible();
  await expect(page.getByRole('region',{name:t.openTitle}).locator('.bt-card')).toHaveCount(0);
  await expect(page.getByRole('link',{name:t.browse}),'the next step is to browse watches').toHaveAttribute('href',`/${locale}/watches`);
  await expect(page.getByRole('heading',{level:2,name:t.howTitle}),'the explainer still opens the page').toBeVisible();
 });

 test(`holds the open list's place while it loads and offers Try again when it fails in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,{buyer:false,list:lots});
  let release=()=>{};const held=new Promise<void>(resolve=>{release=resolve;});
  let failing=true;
  await page.route(url=>url.pathname===`${api}/auction/v2/auctions`,async route=>{
   await held;
   if(failing)return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:{code:'unavailable',request_id:'policy-test'}})});
   return route.fallback();
  });
  await page.goto(`/${locale}/auction-policy`);
  const open=page.getByRole('region',{name:t.openTitle});
  await expect(open.getByText(t.listLoading,{exact:true})).toBeVisible();
  await expect(open.locator('.bt-card .bt-placeholder').first()).toBeVisible();
  release();
  await expect(open.getByText(t.listUnavailable,{exact:true})).toBeVisible();
  await expect(page.getByRole('heading',{level:2,name:t.howTitle}),'the explainer stays through a failed list').toBeVisible();
  failing=false;
  await open.getByRole('button',{name:t.retry}).click();
  await expect(open.locator('.bt-card')).toHaveCount(1);
  await expect(open.getByText(t.listUnavailable,{exact:true})).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'nothing runs off the side').toBe(true);
 });

 test(`does not claim none is open when the list may leave older auctions out in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  // A full page of the most recent auctions, none of them open: an older one may still be.
  const full={items:Array.from({length:100},(_,index)=>lot(`auction-${index}`,`6f708192-a3b4-4ec5-9f60-${String(index).padStart(12,'0')}`,'ended','closed_no_sale',false))};
  const reads=await serve(page,{buyer:false,list:full});
  await page.goto(`/${locale}/auction-policy`);
  await expect(page.getByRole('heading',{name:t.emptyNotFound})).toBeVisible();
  await expect(page.getByText(t.emptyPartialBody,{exact:true})).toBeVisible();
  await expect(page.getByRole('heading',{name:t.empty})).toHaveCount(0);
  expect(reads.at(-1)?.searchParams.get('limit'),'the list is read with the most it serves').toBe('100');
 });

 test(`shows a buyer's earlier purchase and opens that auction's outcome alone in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,{buyer:true,list:lots,records:{'auction-held':purchase}});
  await page.goto(`/${locale}/auction-policy`);
  await expect(page.getByRole('heading',{level:2,name:t.earlierTitle})).toBeVisible();
  const status=page.getByRole('link',{name:t.purchaseStatus});
  await expect(status,'only the auction with a recorded purchase').toHaveCount(1);
  await expect(status).toHaveAttribute('href',`/${locale}/auction-policy?listing_id=${HELD}`);
  await status.click();
  await expect(page).toHaveURL(new RegExp(`/${locale}/auction-policy\\?listing_id=${HELD}$`));
  await expect(page.getByRole('main').getByRole('heading',{level:2,name:names[HELD]})).toBeVisible();
  await expect(page.getByRole('heading',{level:3,name:t.history})).toBeVisible();
  await expect(page.getByText(t.pending,{exact:true})).toBeVisible();
  await expect(page.getByText(t.endedReview,{exact:true})).toBeVisible();
  await expect(page.getByRole('heading',{name:t.howTitle}),'the outcome stands alone').toHaveCount(0);
  await expect(page.getByRole('region',{name:t.openTitle})).toHaveCount(0);
  await expect(page.getByText(names[OPEN])).toHaveCount(0);
  await expect(page.getByRole('link',{name:t.back})).toHaveAttribute('href',`/${locale}/auction-policy`);
  // The page body only: the buyer's navigation links to their reservations on every page.
  await expect(page.getByRole('main').locator('form, a[href*="/checkout"]'),'an earlier purchase offers no way to buy').toHaveCount(0);
 });

 test(`drops an auction that ends while the page is open in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const list={items:[...lots.items]};
  await serve(page,{buyer:false,list});
  await page.goto(`/${locale}/auction-policy`);
  const open=page.getByRole('region',{name:t.openTitle});
  await expect(open.getByRole('heading',{level:3,name:names[OPEN]})).toBeVisible();
  list.items=[lot('auction-open',OPEN,'ended','closed_no_sale',true),...list.items.slice(1)];
  await expect(page.getByRole('heading',{name:t.empty})).toBeVisible({timeout:15000});
  await expect(page.getByText(names[OPEN])).toHaveCount(0);
 });

 test(`keeps the purchases it found while another check fails, and retries it in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,{buyer:true,list:lots,records:{'auction-held':purchase},failOnce:new Set(['auction-closed'])});
  await page.goto(`/${locale}/auction-policy`);
  const status=page.getByRole('link',{name:t.purchaseStatus});
  await expect(page.getByText(t.earlierPartial,{exact:true})).toBeVisible();
  await expect(status).toHaveAttribute('href',`/${locale}/auction-policy?listing_id=${HELD}`);
  await expect(page.getByText(t.earlierUnavailable,{exact:true}),'one failed check does not hide what was found').toHaveCount(0);
  await page.getByRole('button',{name:t.retry}).click();
  await expect(page.getByText(t.earlierPartial,{exact:true})).toHaveCount(0);
  await expect(status).toHaveCount(1);
 });

 test(`says when the earlier purchases could not be checked, and finds them on a retry in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,{buyer:true,list:lots,records:{'auction-held':purchase},failOnce:new Set(['auction-held'])});
  await page.goto(`/${locale}/auction-policy`);
  await expect(page.getByRole('heading',{level:2,name:t.earlierTitle}),'a failed check is not silence').toBeVisible();
  await expect(page.getByText(t.earlierUnavailable,{exact:true})).toBeVisible();
  await expect(page.getByRole('link',{name:t.purchaseStatus})).toHaveCount(0);
  await page.getByRole('button',{name:t.retry}).click();
  await expect(page.getByRole('link',{name:t.purchaseStatus})).toHaveAttribute('href',`/${locale}/auction-policy?listing_id=${HELD}`);
  await expect(page.getByText(t.earlierUnavailable,{exact:true})).toHaveCount(0);
 });
}
