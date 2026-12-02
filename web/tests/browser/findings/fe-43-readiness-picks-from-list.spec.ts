import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import {openFold} from '../helpers/open-fold';
import en from '../../../features/pricing/en.json';
import ar from '../../../features/pricing/ar.json';

/*
 * Buying readiness never asks the buyer to type a reference or a revision. The
 * buyer picks one of their own reservations and one of their own fee previews
 * from short lists that are read only when opened; the draft takes its watch
 * from the picked preview, and a ready reservation links to its own payment
 * page. Seller lines never show to the buyer.
 */

const NOW=new Date('2026-11-28T10:00:00Z');
const api='/api/web/v1';
const BUYER='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const session=(organizations:string[]=[])=>({access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations,organization_grants:[]},access_fingerprint:'fingerprint-1'});
type Answer={status?:number;body:unknown};
const unavailable:Answer={status:503,body:{error:{code:'unavailable',request_id:'finding-test'}}};
/** Signs the buyer in (or leaves a guest signed out) and answers the page's own requests; anything else is an outage. */
async function serve(page:Page,signedIn:boolean|string[],answer:(key:string,address:URL,body:unknown)=>Answer|undefined){
 const seen:{key:string;address:URL;body:unknown}[]=[];
 await page.clock.setFixedTime(NOW);
 await page.route('**/api/**',async route=>{
  const request=route.request(),address=new URL(request.url()),key=`${request.method()} ${address.pathname}`;
  const body=request.postData()?JSON.parse(request.postData()!):undefined;
  seen.push({key,address,body});
  const reply=key===`POST ${api}/identity/v1/accounts/refresh`?signedIn?{body:session(Array.isArray(signedIn)?signedIn:[])}:{status:401,body:{error:{code:'unauthenticated',request_id:'finding-test'}}}
   :signedIn?answer(key,address,body)??unavailable:unavailable;
  await route.fulfill({status:reply.status??200,contentType:'application/json',body:JSON.stringify(reply.body)});
 });
 return seen;
}
const quote=(id:string,subject:string,revision:number,price:number)=>({id,owner_id:BUYER,subject_id:subject,subject_revision:revision,purpose:'purchase',currency:'USD',price_minor:price,schedule_id:'usd-v2',source:'listing',source_verified:true,revision:1,minor_unit_exponent:2,buyer_fee_minor:price*3/100,seller_commission_minor:price*5/100,seller_net_minor:price*95/100,shipping_minor:0,tax_minor:0,payable_minor:price*103/100,sample:true,created_at:'2026-11-28T09:00:00Z',expires_at:'2026-11-28T10:15:00Z',reviewed_at:null,rounding:'half_up',fx:null,commission_basis:'price_excluding_buyer_fee_shipping_tax',policy:{revision:2,buyer_fee_bps:300,seller_commission_bps:500,shipping:'sample_zero',tax:'sample_zero',fx:'not_applied',currency_exponents:{USD:2,LBP:2}}});
const RESERVATION='3c4d5e6f-7081-4b92-8c3d-4e5f6a7b8c9d',QUOTE='4d5e6f70-8192-4ca3-9d4e-5f6a7b8c9d0e',WATCH='5e6f7081-92a3-4db4-8e5f-6a7b8c9d0e1f';
const reservation={reservation_id:RESERVATION,listing_id:WATCH,buyer_id:BUYER,state:'awaiting_payment',total_minor:515000,currency:'USD',revision:2,expires_at:'2026-11-30T18:00:00Z',is_demo:true};
const preview=quote(QUOTE,WATCH,7,500000);
const OTHER='708192a3-b4c5-4d6e-8f70-8192a3b4c5d6';
const other={...quote(OTHER,'92a3b4c5-d6e7-4f80-9102-b3c4d5e6f708',2,320000),purpose:'offer'};
const draft=(body:unknown)=>({id:'6f708192-a3b4-4ec5-9f60-718293a4b5c6',...(body as object),revision:1,updated_at:NOW.toISOString(),status:'draft'});
/** Mirrors the server's binding: a reservation brings the preview it was made with, and any other preview beside it is refused. */
const readiness=(address:URL,state='awaiting_payment'):Answer=>{
 const picked=address.searchParams.get('reservation_id'),chosen=address.searchParams.get('quote_id');
 const rest={release:{payment:false,send_offer:false,accept_offer:false},routes:[],drafts:[]};
 if(picked!==RESERVATION){
  const found=[preview,other].find(item=>item.id===chosen);
  return {body:{...rest,reservation:{status:'not_selected'},quote:found?{status:'available',record:found}:{status:'not_selected'}}};
 }
 // The orders service cannot read a reservation back until its payment notice has arrived.
 if(state==='awaiting_notification')return {body:{...rest,reservation:{status:'unavailable'},quote:{status:'not_selected'}}};
 if(chosen&&chosen!==QUOTE)return {status:409,body:{error:{code:'quote_binding_mismatch',request_id:'finding-test'}}};
 return {body:{...rest,reservation:{status:'available',record:{id:RESERVATION,state,quote_id:QUOTE,listing_id:WATCH,is_demo:true,currency:'USD',total_minor:515000,deadline:'2026-11-30T18:00:00Z',revision:2}},quote:{status:'available',record:preview}}};
};
const answers=(key:string,address:URL,body:unknown)=>key===`GET ${api}/communications/v1/buying/readiness`?readiness(address)
 :key===`GET ${api}/orders/v1/me/reservations`?{body:{items:[reservation],next_cursor:null}}
 :key===`GET ${api}/pricing/v1/quotes`?{body:{items:[preview],total:1,page:1,page_size:20}}
 :key===`POST ${api}/communications/v1/buying/drafts`?{body:draft(body)}
 :undefined;
const both=(key:string,address:URL,body:unknown)=>key===`GET ${api}/pricing/v1/quotes`?{body:{items:[preview,other],total:2,page:1,page_size:20}}:answers(key,address,body);

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en;
 test(`picks a reservation and a fee preview from the buyer's own lists in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const seen=await serve(page,true,answers);
  await page.goto(`/${locale}/buying`);
  const desk=page.locator('.l14-desk');
  await expect(desk.getByRole('heading',{level:3,name:t.saveDraft})).toBeVisible();
  await expect(desk.getByText(t.draftNeedsQuote,{exact:true})).toBeVisible();
  await expect(desk.getByRole('textbox'),'nothing to type before a preview is picked').toHaveCount(0);
  await expect(desk.locator('button:disabled'),'no dead button').toHaveCount(0);
  expect(seen.some(read=>read.key===`GET ${api}/orders/v1/me/reservations`||read.key===`GET ${api}/pricing/v1/quotes`),'closed lists are not read').toBe(false);

  const reservations=desk.getByRole('button',{name:t.pickReservation});
  await openFold(reservations);
  await expect(reservations).toHaveAttribute('aria-expanded','true');
  const reservationList=desk.getByRole('region',{name:t.pickReservation});
  await expect(reservationList.getByRole('radio')).toHaveCount(2);
  await expect(reservationList.getByRole('radio',{name:t.noReservation})).toBeChecked();
  await reservationList.getByRole('radio').nth(1).check();
  await expect(desk.getByRole('link',{name:t.payNow})).toHaveAttribute('href',`/${locale}/checkout/${RESERVATION}`);
  expect(seen.some(read=>read.address.searchParams.get('reservation_id')===RESERVATION),'readiness reads the picked reservation').toBe(true);

  const quotes=desk.getByRole('button',{name:t.pickQuote});
  await openFold(quotes);
  const quoteList=desk.getByRole('region',{name:t.pickQuote});
  await expect(quoteList.getByRole('radio')).toHaveCount(2);
  await quoteList.getByRole('radio').nth(1).check();
  await expect(desk.getByText(t.draftFor,{exact:true})).toBeVisible();
  await expect(desk.getByText(t.buyerFee,{exact:true})).toBeVisible();
  await expect(desk.getByText(t.payable,{exact:true})).toBeVisible();
  await expect(desk.getByText(t.sellerCommission,{exact:true}),'seller lines stay with the seller').toHaveCount(0);
  await expect(desk.getByText(t.sellerNet,{exact:true})).toHaveCount(0);
  await expect(desk.getByRole('textbox'),'the amount is the only field').toHaveCount(1);

  await desk.getByRole('textbox',{name:t.amount}).fill('4800');
  await desk.getByRole('button',{name:t.saveDraft}).click();
  await expect(desk.getByText(t.saved,{exact:true})).toBeVisible();
  const saved=seen.find(read=>read.key===`POST ${api}/communications/v1/buying/drafts`)?.body as Record<string,unknown>|undefined;
  expect(saved,'the draft is for the picked preview\'s watch').toMatchObject({subject_id:WATCH,subject_revision:7,amount_minor:480000,currency:'USD'});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'nothing runs off the side').toBe(true);
 });

 test(`says plainly when the buyer has no reservation yet in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,true,(key,address,body)=>key===`GET ${api}/orders/v1/me/reservations`?{body:{items:[],next_cursor:null}}:answers(key,address,body));
  await page.goto(`/${locale}/buying`);
  const desk=page.locator('.l14-desk');
  await openFold(desk.getByRole('button',{name:t.pickReservation}));
  const list=desk.getByRole('region',{name:t.pickReservation});
  await expect(list.getByRole('heading',{name:t.noReservations})).toBeVisible();
  await expect(list.getByRole('link',{name:t.browseWatches})).toHaveAttribute('href',`/${locale}/watches`);
  await expect(list.getByRole('radio')).toHaveCount(0);
 });

 test(`holds one pick at a time and reads each list once per opening in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const seen=await serve(page,true,both);
  const read=(path:string)=>seen.filter(item=>item.key===`GET ${api}/${path}`);
  await page.goto(`/${locale}/buying`);
  const desk=page.locator('.l14-desk'),pay=desk.getByRole('link',{name:t.payNow});
  const reservations=desk.getByRole('button',{name:t.pickReservation}),quotes=desk.getByRole('button',{name:t.pickQuote});
  const reservationList=desk.getByRole('region',{name:t.pickReservation}),quoteList=desk.getByRole('region',{name:t.pickQuote});
  await openFold(reservations);
  await reservationList.getByRole('radio').nth(1).check();
  await expect(pay).toBeVisible();
  await openFold(quotes);
  await expect(quoteList.getByRole('radio').nth(1),'the reservation brings its own preview').toBeChecked();

  await quoteList.getByRole('radio').nth(2).check();
  await expect(reservationList.getByRole('radio',{name:t.noReservation}),'picking another preview lets the reservation go').toBeChecked();
  await expect(pay).toHaveCount(0);
  await expect(desk.getByRole('textbox',{name:t.amount})).toBeVisible();
  await reservationList.getByRole('radio').nth(1).check();
  await expect(pay).toBeVisible();
  await expect(quoteList.getByRole('radio').nth(1)).toBeChecked();
  expect(read('communications/v1/buying/readiness').filter(item=>item.address.searchParams.has('reservation_id')&&item.address.searchParams.has('quote_id')),'the two picks are never sent together').toEqual([]);

  expect(read('orders/v1/me/reservations'),'one read for one opening').toHaveLength(1);
  expect(read('pricing/v1/quotes')).toHaveLength(1);
  await reservations.click();
  await expect(reservations).toHaveAttribute('aria-expanded','false');
  await openFold(reservations);
  await expect(reservationList.getByRole('radio')).toHaveCount(2);
  expect(read('orders/v1/me/reservations'),'opening again reads again').toHaveLength(2);
 });

 for(const [state,lines] of [['payment_unknown',[`${t.state}: ${t.paymentUnknown}`]],['awaiting_notification',[`${t.state}: ${t.awaitingNotification}`,t.notificationPending]]] as const){
  test(`offers no payment link for a ${state} reservation in ${locale} ${theme}`,async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   await serve(page,true,(key,address,body)=>key===`GET ${api}/communications/v1/buying/readiness`?readiness(address,state)
    :key===`GET ${api}/orders/v1/me/reservations`?{body:{items:[{...reservation,state}],next_cursor:null}}
    :answers(key,address,body));
   await page.goto(`/${locale}/buying`);
   const desk=page.locator('.l14-desk');
   await openFold(desk.getByRole('button',{name:t.pickReservation}));
   await desk.getByRole('region',{name:t.pickReservation}).getByRole('radio').nth(1).check();
   for(const line of lines)await expect(desk.getByText(line,{exact:true}).first(),'the card has answered for the picked reservation').toBeVisible();
   await expect(desk.getByRole('link',{name:t.payNow})).toHaveCount(0);
  });
 }

 test(`drops a failed save's retry once the amount changes in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,true,(key,address,body)=>key===`POST ${api}/communications/v1/buying/drafts`?undefined:answers(key,address,body));
  await page.goto(`/${locale}/buying`);
  const desk=page.locator('.l14-desk');
  await openFold(desk.getByRole('button',{name:t.pickQuote}));
  await desk.getByRole('region',{name:t.pickQuote}).getByRole('radio').nth(1).check();
  const amount=desk.getByRole('textbox',{name:t.amount});
  await amount.fill('4800');
  await desk.getByRole('button',{name:t.saveDraft}).click();
  const retry=desk.getByRole('button',{name:t.retry});
  await expect(retry).toBeVisible();
  await amount.fill('4700');
  await expect(retry,'a retry would send the old amount').toHaveCount(0);
 });
}
