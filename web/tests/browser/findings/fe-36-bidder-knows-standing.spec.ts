import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import {shot} from '../visual/shot';
import en from '../../../features/auction-management/en.json';
import ar from '../../../features/auction-management/ar.json';
import maximumEn from '../../../features/proxy-bid/en.json';
import maximumAr from '../../../features/proxy-bid/ar.json';
import policyEn from '../../../features/auction-policy/en.json';
import policyAr from '../../../features/auction-policy/ar.json';

/*
 * A signed-in buyer reads where they stand in a running auction: one line says
 * whether they are the highest bidder or were outbid, "Bid again" fills in the
 * next minimum, their own history rows are marked, a bid that another maximum
 * beats at once says so, and a maximum saved in this visit shows with a way to
 * change it that holds focus and gives it back. The bid form names its field,
 * keeps a refused amount's reason beside it with the buyer still there, and sends
 * from the keyboard. The last check keeps pictures of that live watch page for
 * review.
 */

const NOW=new Date('2026-11-28T10:00:00Z');
const api='/api/web/v1';
const BUYER='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const WATCH='7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',AUCTION='8b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e',QUOTE='9c3d4e5f-6a7b-4c8d-8e9f-1a2b3c4d5e6f';
const PHOTO=`${api}/catalog/v1/listings/${WATCH}/photos/front/detail`;
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==','base64');
const watch={id:WATCH,revision:1,title:'Omega Speedmaster Professional Moonwatch',brand:'Omega',model:'Speedmaster',location:'Beirut',price:{amount:'200.00',currency:'USD'},sale_mode:'auction',sale_state:'available',thumbnail:null,published_at:'2026-11-01T00:00:00Z',ends_at:'2026-11-30T18:00:00Z',demo:false,description:'',condition:'Very good',included_items:[],modified:false,modified_parts:[],photos:[{id:'front',url:PHOTO,alt:'Front of the watch'}],media_state:'available',seller:{display_name:'Test Seller',kind:'private',completed_sales:null,joined_at:null},assurance:{kind:'private_inspection',status:'unavailable'},history:null};
const lot=(change:Record<string,unknown>={})=>({id:AUCTION,listing_id:WATCH,currency:'USD',opening_minor:20000,current_minor:20000,next_minimum_minor:21000,increment_bands:[{from_minor:0,step_minor:1000}],starts_at:'2026-11-27T10:00:00Z',ends_at:'2026-11-30T18:00:00Z',server_time:NOW.toISOString(),revision:1,accepted_sequence:1,rules_version:'fixed-end.v2',extension_policy:'never',high_value_minor:1000000,reserve_set:false,leader:null,status:'live',mode:'bidding',...change});
const bid=(sequence:number,bidder_label:string,amount:string)=>({sequence,bidder_label,amount:{amount,currency:'USD'},accepted_at:'2026-11-28T09:00:00Z'});
const snapshot=(change:Record<string,unknown>={})=>({auction_id:AUCTION,listing_id:WATCH,revision:1,last_sequence:1,current_price:{amount:'200.00',currency:'USD'},opening_price:{amount:'200.00',currency:'USD'},server_time:NOW.toISOString(),starts_at:'2026-11-27T10:00:00Z',ends_at:'2026-11-30T18:00:00Z',end_version:1,status:'open',bids:[bid(1,'Bidder A19F','200.00')],history_truncated:false,...change});
const standing=(my_status:'leading'|'outbid',current_price_minor:number)=>({auction_id:AUCTION,listing_id:WATCH,my_status,leader:'Bidder A19F',current_price_minor,currency:'USD'});

type QuoteBody={subject_id:string;subject_revision:number;price_minor:number};
const quote=({subject_id,subject_revision,price_minor}:QuoteBody)=>{
 const fee=price_minor*3/100,commission=price_minor*5/100;
 return {id:QUOTE,owner_id:BUYER,subject_id,subject_revision,purpose:'bid',currency:'USD',price_minor,schedule_id:'usd-v2',source:'sample',source_verified:false,sample:true,minor_unit_exponent:2,revision:1,rounding:'half_up',fx:null,commission_basis:'price_excluding_buyer_fee_shipping_tax',buyer_fee_minor:fee,seller_commission_minor:commission,seller_net_minor:price_minor-commission,shipping_minor:0,tax_minor:0,payable_minor:price_minor+fee,created_at:NOW.toISOString(),expires_at:'2026-11-28T10:10:00Z',reviewed_at:null,policy:{buyer_fee_bps:300,seller_commission_bps:500,shipping:'sample_zero',tax:'sample_zero',fx:'not_applied',currency_exponents:{USD:2,LBP:2}}};
};

type State={lot:ReturnType<typeof lot>;snapshot:ReturnType<typeof snapshot>;mine:ReturnType<typeof standing>[];afterBid?:()=>void;refusal?:string;policyFails?:boolean;
 /** Auction list reads wait for this. */
 hold?:Promise<void>;
 /** What happens to the next saved maximum: refused in its outcome, refused as a conflict, or never answered. */
 maximum?:{denied:string}|{conflict:string}|'dropped';
 afterMaximum?:()=>void;
 /** The retry key of every maximum sent. */
 keys?:string[];
 /** The public price an accepted maximum is answered with. */
 answered?:number};
/** Answers the watch page's own requests for a signed-in buyer from `state`; anything else is an outage. */
async function serve(page:Page,state:State){
 let asked:QuoteBody={subject_id:AUCTION,subject_revision:1,price_minor:0};
 await page.clock.setFixedTime(NOW);
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
  const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(path===PHOTO)return route.fulfill({contentType:'image/png',body:PNG});
  if(key===`POST ${api}/identity/v1/accounts/refresh`)return json(session);
  if(key===`GET ${api}/catalog/v1/discovery/watches/${WATCH}`)return json(watch);
  if(key===`GET ${api}/catalog/v1/discovery/watches/${WATCH}/auction`)return json({state:'available',snapshot:state.snapshot});
  if(key===`GET ${api}/catalog/v1/discovery/watches`)return json({items:[],next_cursor:null,server_time:NOW.toISOString()});
  if(key===`GET ${api}/auction/v2/auctions`||key===`GET ${api}/auction/v1/auctions`){
   await state.hold;
   return json({items:[state.lot]});
  }
  if(key===`GET ${api}/auction/v1/my-bids`)return json({items:state.mine,next_cursor:null});
  if(key===`GET ${api}/auction/v2/auctions/${AUCTION}/my-prebid`&&!state.policyFails)return json({operation:null});
  if(key===`POST ${api}/pricing/v1/quotes`){asked=request.postDataJSON() as QuoteBody;return json(quote(asked));}
  if(key===`POST ${api}/pricing/v1/quotes/${QUOTE}/review`)return json({...quote(asked),reviewed_at:'2026-11-28T10:00:01Z'});
  const outcome={operation_id:'operation-1',status:'succeeded',code:'accepted',auction_id:AUCTION,revision:2,server_time:NOW.toISOString()};
  if(key===`POST ${api}/auction/v1/auctions/${AUCTION}/bids`){
   if(state.refusal)return json({...outcome,status:'denied',code:state.refusal});
   state.afterBid?.();return json({...outcome,accepted_sequence:3,current_minor:state.lot.current_minor});
  }
  // The accepted maximum leaves the public price one step above the opening bid.
  if(key===`POST ${api}/auction/v1/auctions/${AUCTION}/maximum`){
   state.keys?.push(request.headers()['idempotency-key']);
   const next=state.maximum;state.maximum=undefined;
   if(next==='dropped')return route.abort();
   if(next&&'denied' in next)return json({...outcome,status:'denied',code:next.denied});
   if(next)return json({error:{code:next.conflict,request_id:'standing-test'}},409);
   state.afterMaximum?.();return json({...outcome,accepted_sequence:2,current_minor:state.answered??21000});
  }
  return json({error:{code:'unavailable',request_id:'standing-test'}},503);
 });
}
/** The prices these pages write, as a buyer reads them in each language. */
const PRICE={
 en:{'210':'210.00 USD','220':'220.00 USD','300':'300.00 USD','320':'320.00 USD','350':'350.00 USD'},
 ar:{'210':'٢١٠٫٠٠ USD','220':'٢٢٠٫٠٠ USD','300':'٣٠٠٫٠٠ USD','320':'٣٢٠٫٠٠ USD','350':'٣٥٠٫٠٠ USD'},
} as const;
const fits=(page:Page)=>page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1);

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en,maximum=locale==='ar'?maximumAr:maximumEn,policyText=locale==='ar'?policyAr:policyEn;
 test(`tells the highest bidder they lead and marks their own rows in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,{lot:lot({current_minor:21000,next_minimum_minor:22000,accepted_sequence:2}),mine:[standing('leading',21000)],
   snapshot:snapshot({last_sequence:2,current_price:{amount:'210.00',currency:'USD'},bids:[bid(2,'Bidder A19F','210.00'),bid(1,'Bidder C3E0','200.00')]})});
  await page.goto(`/${locale}/watches/${WATCH}`);
  const live=page.locator('.live-auction');
  await expect(live.getByText(t.leading,{exact:true})).toBeVisible();
  const rows=live.locator('.live-auction-history [role=listitem]');
  await expect(rows.filter({hasText:'Bidder A19F'}).getByText(t.you,{exact:true})).toBeVisible();
  await expect(rows.filter({hasText:'Bidder C3E0'}).getByText(t.you,{exact:true})).toHaveCount(0);
  await expect(page.getByRole('button',{name:t.bidAgain})).toHaveCount(0);
  expect(await fits(page),'nothing runs off the side').toBe(true);
 });

 test(`tells an outbid buyer the current bid and fills in the next minimum on Bid again in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  // The auction on screen is one bid behind the buyer's standing.
  const state:State={lot:lot({current_minor:30000,next_minimum_minor:31000,accepted_sequence:2}),mine:[standing('outbid',32000)],
   snapshot:snapshot({last_sequence:2,current_price:{amount:'320.00',currency:'USD'},bids:[bid(2,'Bidder A19F','320.00'),bid(1,'Bidder C3E0','200.00')]})};
  await serve(page,state);
  await page.goto(`/${locale}/watches/${WATCH}`);
  const live=page.locator('.live-auction'),field=page.locator('.auction-bid-panel').getByLabel(t.amount),again=live.getByRole('button',{name:t.bidAgain});
  await expect(live.getByText(t.outbidStanding.replace('{amount}',PRICE[locale]['320']),{exact:true})).toBeVisible();
  await expect(again).toBeVisible();
  await expect(field).toHaveValue('');
  // The held reads are let go well inside the four seconds a request may take.
  let release=()=>{};state.hold=new Promise<void>(resolve=>{release=resolve;});
  state.lot=lot({current_minor:32000,next_minimum_minor:33000,accepted_sequence:3,revision:2});
  await again.click();
  await expect(field,'nothing is filled in before the auction is read again').toHaveValue('');
  release();
  await expect(field).toHaveValue('330');
  await expect(field).toBeFocused();
  expect(await fits(page),'nothing runs off the side').toBe(true);
 });

 test(`says at once when another maximum outbids a new bid in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const state:State={lot:lot(),mine:[],snapshot:snapshot()};
  // The bid is accepted as the second in sequence and a saved maximum answers it with the third.
  state.afterBid=()=>{
   state.lot=lot({current_minor:22000,next_minimum_minor:23000,accepted_sequence:3,revision:2});
   state.snapshot=snapshot({revision:2,last_sequence:3,current_price:{amount:'220.00',currency:'USD'},bids:[bid(3,'Bidder A19F','220.00'),bid(2,'Bidder 7C2D','210.00'),bid(1,'Bidder A19F','200.00')]});
   state.mine=[standing('outbid',22000)];
  };
  await serve(page,state);
  await page.goto(`/${locale}/watches/${WATCH}`);
  const panel=page.locator('.auction-bid-panel');
  await panel.getByLabel(t.amount).fill('210');
  await panel.getByRole('button',{name:t.fees}).click();
  await panel.getByRole('checkbox').check();
  await panel.getByRole('button',{name:t.bid,exact:true}).click();
  await expect(panel.getByText(t.outbidAtOnce.replace('{amount}',PRICE[locale]['210']),{exact:true})).toBeVisible();
  await expect(panel.getByText(t.accepted,{exact:true})).toHaveCount(0);
  const live=page.locator('.live-auction'),rows=live.locator('.live-auction-history [role=listitem]');
  await expect(live.getByText(t.outbidStanding.replace('{amount}',PRICE[locale]['220']),{exact:true})).toBeVisible();
  await expect(rows.and(page.locator('[data-sequence="2"]')).getByText(t.you,{exact:true}),'the bid just sent is the buyer’s own').toBeVisible();
  await expect(rows.getByText(t.you,{exact:true})).toHaveCount(1);
 });

 test(`keeps the bid form's errors beside its field and sends it from the keyboard in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const state:State={lot:lot(),mine:[],snapshot:snapshot(),refusal:'bid_too_low'};
  await serve(page,state);
  const sent:string[]=[];
  page.on('request',request=>{if(request.method()==='POST')sent.push(new URL(request.url()).pathname);});
  await page.goto(`/${locale}/watches/${WATCH}`);
  const panel=page.locator('.auction-bid-panel'),field=panel.getByLabel(t.amount),reason=panel.getByRole('alert');
  await field.fill('1,200');
  await panel.getByRole('button',{name:t.fees}).click();
  await expect(reason).toHaveText(t.amountInvalid);
  await expect(field).toHaveAttribute('aria-invalid','true');
  await expect(field).toHaveAccessibleDescription(t.amountInvalid);
  await expect(field).toBeFocused();
  expect(sent.filter(path=>path.includes('/pricing/')),'an unclear amount asks for no fee preview').toHaveLength(0);

  await field.fill('210');
  await expect(reason).toHaveCount(0);
  await expect(field).not.toHaveAttribute('aria-invalid','true');
  // Enter asks for the fee preview first, then places the bid once the preview is confirmed.
  await field.press('Enter');
  await panel.getByRole('checkbox').check();
  expect(sent.filter(path=>path.endsWith('/bids'))).toHaveLength(0);
  await field.press('Enter');
  await expect(reason).toHaveText(t.bid_too_low);
  await expect(field).toHaveAttribute('aria-invalid','true');
  await expect(field).toBeFocused();
  expect(sent.filter(path=>path.endsWith('/bids'))).toHaveLength(1);

  state.refusal=undefined;
  await field.fill('220');
  await field.press('Enter');
  await panel.getByRole('checkbox').check();
  await field.press('Enter');
  await expect(panel.getByText(t.accepted,{exact:true})).toBeVisible();
  await expect(reason).toHaveCount(0);
  expect(sent.filter(path=>path.endsWith('/bids'))).toHaveLength(2);
  expect(await fits(page),'nothing runs off the side').toBe(true);
 });

 test(`shows a saved private maximum and changes it in a dialog that returns focus in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const state:State={lot:lot(),mine:[],snapshot:snapshot()};
  // The saved maximum writes the second row of the history.
  state.afterMaximum=()=>{state.snapshot=snapshot({revision:2,last_sequence:2,current_price:{amount:'210.00',currency:'USD'},bids:[bid(2,'Bidder 7C2D','210.00'),bid(1,'Bidder A19F','200.00')]});};
  await serve(page,state);
  await page.goto(`/${locale}/watches/${WATCH}`);
  const panel=page.locator('.proxy-panel'),field=panel.locator('input');
  await field.fill('300');
  await field.press('Enter');
  await expect(panel.getByRole('button',{name:maximum.setMaximum})).toBeFocused();
  await page.keyboard.press('Enter');
  const saved=(amount:'300'|'350')=>maximum.yourMaximum.replace('{amount}',PRICE[locale][amount]);
  await expect(panel.getByText(saved('300'),{exact:true})).toBeVisible();
  await expect(panel.getByText(maximum.acknowledged,{exact:true})).toBeVisible();
  const rows=page.locator('.live-auction-history [role=listitem]');
  await expect(rows.and(page.locator('[data-sequence="2"]')).getByText(t.you,{exact:true}),'the row the maximum wrote is the buyer’s own').toBeVisible({timeout:10000});
  await expect(rows.getByText(t.you,{exact:true})).toHaveCount(1);
  const change=panel.getByRole('button',{name:maximum.change}),dialog=page.getByRole('dialog',{name:maximum.changeTitle});
  await change.focus();
  await page.keyboard.press('Enter');
  await expect(dialog.locator('input')).toBeFocused();
  for(let press=0;press<6;press++){
   await page.keyboard.press('Tab');
   await expect.poll(()=>dialog.evaluate(node=>node.contains(document.activeElement)),{message:'focus stays in the dialog'}).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(change).toBeFocused();
  await page.keyboard.press('Enter');
  await dialog.locator('input').fill('350');
  await dialog.locator('input').press('Enter');
  await expect(dialog.getByRole('button',{name:maximum.setMaximum})).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(panel.getByText(saved('350'),{exact:true})).toBeVisible();
  await expect(change).toBeFocused();
  expect(await fits(page),'nothing runs off the side').toBe(true);
 });

 test(`says beside the dialog's field why a changed maximum was refused in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const state:State={lot:lot(),mine:[],snapshot:snapshot()};
  await serve(page,state);
  await page.goto(`/${locale}/watches/${WATCH}`);
  const panel=page.locator('.proxy-panel');
  await panel.locator('input').fill('300');
  await panel.locator('input').press('Enter');
  await expect(panel.getByRole('button',{name:maximum.setMaximum})).toBeFocused();
  await page.keyboard.press('Enter');
  await panel.getByRole('button',{name:maximum.change}).click();
  const dialog=page.getByRole('dialog',{name:maximum.changeTitle}),field=dialog.locator('input');
  // The auction can refuse the amount in its answer, or answer the request with a conflict.
  const refusals=[{amount:'250',next:{denied:'maximum_must_increase'},reason:maximum.maximum_must_increase},
   {amount:'260',next:{conflict:'bid_too_low'},reason:maximum.bid_too_low}];
  for(const {amount,next,reason} of refusals){
   await field.fill(amount);
   await expect(field).not.toHaveAttribute('aria-invalid','true');
   await field.press('Enter');
   await expect(dialog.getByRole('button',{name:maximum.setMaximum})).toBeFocused();
   state.maximum=next;
   await page.keyboard.press('Enter');
   await expect(dialog.getByText(reason,{exact:true})).toBeVisible();
   await expect(field).toHaveAttribute('aria-invalid','true');
   await expect(field).toHaveAccessibleDescription(`${maximum.howItWorks} ${reason}`);
   await expect(field).toBeFocused();
  }
  expect(await fits(page),'nothing runs off the side').toBe(true);
 });

 test(`keeps an unanswered change and retries the very same request in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const state:State={lot:lot(),mine:[],snapshot:snapshot(),keys:[]};
  await serve(page,state);
  await page.goto(`/${locale}/watches/${WATCH}`);
  const panel=page.locator('.proxy-panel');
  await panel.locator('input').fill('300');
  await panel.locator('input').press('Enter');
  await expect(panel.getByRole('button',{name:maximum.setMaximum})).toBeFocused();
  await page.keyboard.press('Enter');
  const change=panel.getByRole('button',{name:maximum.change}),dialog=page.getByRole('dialog',{name:maximum.changeTitle});
  await change.click();
  await dialog.locator('input').fill('350');
  await dialog.locator('input').press('Enter');
  await expect(dialog.getByRole('button',{name:maximum.setMaximum})).toBeFocused();
  state.maximum='dropped';
  await page.keyboard.press('Enter');
  await expect(dialog.getByText(maximum.uncertain,{exact:true})).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(change).toBeFocused();
  await expect(panel.getByText(maximum.uncertain,{exact:true}),'the card says the change is unconfirmed').toBeVisible();
  await change.click();
  await expect(dialog.locator('input')).toHaveValue('350');
  await expect(dialog.locator('input')).toBeDisabled();
  await dialog.getByRole('button',{name:maximum.retry}).click();
  await expect(dialog).toHaveCount(0);
  await expect(panel.getByText(maximum.yourMaximum.replace('{amount}',PRICE[locale]['350']),{exact:true})).toBeVisible();
  const [first,dropped,retried]=state.keys!;
  expect(state.keys).toHaveLength(3);
  expect(dropped).not.toBe(first);
  expect(retried,'the retry is the same request').toBe(dropped);
 });

 test(`says another buyer bid higher only when the saved maximum was answered above it, in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const state:State={lot:lot(),mine:[],snapshot:snapshot()};
  await serve(page,state);
  await page.goto(`/${locale}/watches/${WATCH}`);
  const panel=page.locator('.proxy-panel'),field=panel.locator('input');
  await field.fill('300');
  await field.press('Enter');
  await expect(panel.getByRole('button',{name:maximum.setMaximum})).toBeFocused();
  // The price passes the saved maximum afterwards, as the buyer's own higher bid would make it.
  state.afterMaximum=()=>{state.lot=lot({current_minor:35000,next_minimum_minor:36000,accepted_sequence:3,revision:2});};
  await page.keyboard.press('Enter');
  await expect(panel.getByText(maximum.priceAbove,{exact:true})).toBeVisible({timeout:10000});
  await expect(panel.getByText(maximum.passed,{exact:true})).toHaveCount(0);
 });

 test(`says at once that another buyer bid higher than a new maximum in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,{lot:lot(),mine:[],snapshot:snapshot(),answered:31000});
  await page.goto(`/${locale}/watches/${WATCH}`);
  const panel=page.locator('.proxy-panel'),field=panel.locator('input');
  await field.fill('300');
  await field.press('Enter');
  await expect(panel.getByRole('button',{name:maximum.setMaximum})).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(panel.getByText(maximum.passed,{exact:true})).toBeVisible();
 });

 test(`takes no new bid or maximum while the sale is held in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,{lot:lot({current_minor:32000,next_minimum_minor:33000,accepted_sequence:2,mode:'listing_edit_pending'}),mine:[standing('outbid',32000)],
   snapshot:snapshot({last_sequence:2,current_price:{amount:'320.00',currency:'USD'},bids:[bid(2,'Bidder A19F','320.00'),bid(1,'Bidder C3E0','200.00')]})});
  await page.goto(`/${locale}/watches/${WATCH}`);
  const live=page.locator('.live-auction'),panel=page.locator('.proxy-panel');
  await expect(live.getByText(t.outbidStanding.replace('{amount}',PRICE[locale]['320']),{exact:true})).toBeVisible();
  await expect(panel.getByText(t.saleHeld,{exact:true})).toBeVisible();
  await expect(panel.locator('button[type=submit]')).toBeDisabled();
  await expect(page.getByRole('button',{name:t.bidAgain})).toHaveCount(0);
  expect(await fits(page),'nothing runs off the side').toBe(true);
 });

 test(`pictures the live auction watch page for its buyer in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const state:State={lot:lot({current_minor:32000,next_minimum_minor:33000,accepted_sequence:2}),mine:[standing('outbid',32000)],
   snapshot:snapshot({last_sequence:2,current_price:{amount:'320.00',currency:'USD'},bids:[bid(2,'Bidder A19F','320.00'),bid(1,'Bidder C3E0','200.00')]})};
  await serve(page,state);
  await page.goto(`/${locale}/watches/${WATCH}`);
  const live=page.locator('.live-auction'),panel=page.locator('.auction-bid-panel'),policy=page.locator('.auction-policy-panel');
  await expect(live.getByText(t.outbidStanding.replace('{amount}',PRICE[locale]['320']),{exact:true})).toBeVisible();
  await expect(panel.getByLabel(t.amount)).toBeVisible();
  await expect(page.locator('.proxy-panel input')).toBeVisible();
  await expect(policy.getByText(policyText.excluded,{exact:true})).toBeVisible();
  await expect(policy.getByText(policyText.loading,{exact:true})).toHaveCount(0);
  const name=`fe-36-watch-live-${locale}-${theme}`;
  const picture=async(part:string,block:typeof live)=>{
   await block.evaluate(node=>node.scrollIntoView({block:'center',behavior:'instant'}));
   await shot(page,`${name}-${part}`,{scrolled:true});
  };
  await shot(page,`${name}-top`);
  await picture('standing',live);
  await picture('bidding',panel);
  await picture('policy',policy);
  // The policy card's own failed read, with its retry, as the same buyer sees it on the next refresh.
  state.policyFails=true;
  await expect(policy.getByText(policyText.unavailable,{exact:true})).toBeVisible({timeout:15000});
  await expect(policy.getByRole('button',{name:policyText.retry})).toBeVisible();
  await picture('policy-failed',policy);
  expect(await fits(page),'nothing runs off the side').toBe(true);
 });
}
