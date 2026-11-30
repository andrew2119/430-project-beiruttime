import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import en from '../../../features/proxy-bid/en.json';
import ar from '../../../features/proxy-bid/ar.json';

/*
 * The private maximum form explains itself in two short sentences, shows no
 * technical ceiling, tariff or sample wording, refuses an unclear amount beside
 * the field and keeps the buyer there, and submits from the keyboard through the
 * fee review to a saved amount that takes focus.
 */

const NOW=new Date('2026-11-28T10:00:00Z');
const api='/api/web/v1';
const BUYER='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const WATCH='7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',AUCTION='8b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e',QUOTE='9c3d4e5f-6a7b-4c8d-8e9f-1a2b3c4d5e6f';
const PHOTO=`${api}/catalog/v1/listings/${WATCH}/photos/front/detail`;
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==','base64');
const watch={id:WATCH,revision:1,title:'Omega Speedmaster Professional Moonwatch',brand:'Omega',model:'Speedmaster',location:'Beirut',price:{amount:'200.00',currency:'USD'},sale_mode:'auction',sale_state:'available',thumbnail:null,published_at:'2026-11-01T00:00:00Z',ends_at:'2026-11-30T18:00:00Z',demo:false,description:'',condition:'Very good',included_items:[],modified:false,modified_parts:[],photos:[{id:'front',url:PHOTO,alt:'Front of the watch'}],media_state:'available',seller:{display_name:'Test Seller',kind:'private',completed_sales:null,joined_at:null},assurance:{kind:'private_inspection',status:'unavailable'},history:null};
const lot={id:AUCTION,listing_id:WATCH,currency:'USD',opening_minor:20000,current_minor:20000,next_minimum_minor:21000,increment_bands:[{from_minor:0,step_minor:1000}],starts_at:'2026-11-27T10:00:00Z',ends_at:'2026-11-30T18:00:00Z',server_time:NOW.toISOString(),revision:1,accepted_sequence:1,rules_version:'fixed-end.v2',extension_policy:'never',high_value_minor:1000000,reserve_set:false,leader:null,status:'live',mode:'bidding'};
const snapshot={auction_id:AUCTION,listing_id:WATCH,revision:1,last_sequence:1,current_price:{amount:'200.00',currency:'USD'},opening_price:{amount:'200.00',currency:'USD'},server_time:NOW.toISOString(),starts_at:'2026-11-27T10:00:00Z',ends_at:'2026-11-30T18:00:00Z',end_version:1,status:'open',bids:[{sequence:1,bidder_label:'Bidder A19F',amount:{amount:'200.00',currency:'USD'},accepted_at:'2026-11-28T09:00:00Z'}],history_truncated:false};

type QuoteBody={subject_id:string;subject_revision:number;price_minor:number};
const quote=({subject_id,subject_revision,price_minor}:QuoteBody)=>{
 const fee=price_minor*3/100,commission=price_minor*5/100;
 return {id:QUOTE,owner_id:BUYER,subject_id,subject_revision,purpose:'bid',currency:'USD',price_minor,schedule_id:'usd-v2',source:'sample',source_verified:false,sample:true,minor_unit_exponent:2,revision:1,rounding:'half_up',fx:null,commission_basis:'price_excluding_buyer_fee_shipping_tax',buyer_fee_minor:fee,seller_commission_minor:commission,seller_net_minor:price_minor-commission,shipping_minor:0,tax_minor:0,payable_minor:price_minor+fee,created_at:NOW.toISOString(),expires_at:'2026-11-28T10:10:00Z',reviewed_at:null,policy:{buyer_fee_bps:300,seller_commission_bps:500,shipping:'sample_zero',tax:'sample_zero',fx:'not_applied',currency_exponents:{USD:2,LBP:2}}};
};
// The old panel printed its numeric ceiling and named its tariff.
const TECHNICAL=/90[,.]?000|٩٠[٬,.]?٠٠٠|tariff|sample|limit|تعرفة|تعريفة/i;

/** Answers the buyer's auction page and keeps what the form sends; anything else is an outage. */
async function serve(page:Page){
 const sent={quotes:[] as QuoteBody[],maximums:[] as unknown[]};
 await page.clock.setFixedTime(NOW);
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
  const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(path===PHOTO)return route.fulfill({contentType:'image/png',body:PNG});
  if(key===`POST ${api}/identity/v1/accounts/refresh`)return json(session);
  if(key===`GET ${api}/catalog/v1/discovery/watches/${WATCH}`)return json(watch);
  if(key===`GET ${api}/catalog/v1/discovery/watches/${WATCH}/auction`)return json({state:'available',snapshot});
  if(key===`GET ${api}/auction/v2/auctions`||key===`GET ${api}/auction/v1/auctions`)return json({items:[lot]});
  if(key===`GET ${api}/auction/v1/my-bids`)return json({items:[],next_cursor:null});
  if(key===`POST ${api}/pricing/v1/quotes`){const asked=request.postDataJSON() as QuoteBody;sent.quotes.push(asked);return json(quote(asked));}
  if(key===`POST ${api}/pricing/v1/quotes/${QUOTE}/review`)return json({...quote(sent.quotes[sent.quotes.length-1]),reviewed_at:'2026-11-28T10:00:01Z'});
  if(key===`POST ${api}/auction/v1/auctions/${AUCTION}/maximum`){sent.maximums.push(request.postDataJSON());return json({operation_id:'operation-1',status:'succeeded',code:'accepted',auction_id:AUCTION,revision:1,accepted_sequence:1,current_minor:20000,server_time:NOW.toISOString()});}
  return json({error:{code:'unavailable',request_id:'maximum-test'}},503);
 });
 return sent;
}
/** The prices these pages write, as a buyer reads them in each language. */
const PRICE={
 en:{'9':'9.00 USD','300':'300.00 USD','309':'309.00 USD'},
 ar:{'9':'٩٫٠٠ USD','300':'٣٠٠٫٠٠ USD','309':'٣٠٩٫٠٠ USD'},
} as const;
const fits=(page:Page)=>page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1);

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en;
 test(`explains the private maximum plainly and takes it from the keyboard in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const sent=await serve(page);
  await page.goto(`/${locale}/buyer/auctions/${WATCH}`);
  const panel=page.locator('.proxy-panel'),field=panel.locator('input'),feedback=panel.locator('p[role=status]');
  await expect(panel.getByText(t.howItWorks,{exact:true})).toBeVisible();
  await expect(field).toBeVisible();
  await expect(panel).not.toContainText(TECHNICAL);

  await field.fill('1,200');
  await field.press('Enter');
  await expect(feedback).toHaveText(t.invalidAmount);
  await expect(field).toHaveAttribute('aria-invalid','true');
  await expect(field).toBeFocused();
  expect(sent.quotes,'an unclear amount asks for no fee preview').toHaveLength(0);

  await field.fill('300');
  await expect(field).not.toHaveAttribute('aria-invalid','true');
  await field.press('Enter');
  const preview=panel.locator('.proxy-quote');
  await expect(preview).toContainText(PRICE[locale]['9']);
  await expect(preview).toContainText(PRICE[locale]['309']);
  await expect(preview).toContainText(t.sampleFeePolicy);
  await expect(panel).not.toContainText(TECHNICAL);
  await expect(panel.getByRole('button',{name:t.setMaximum})).toBeFocused();
  expect(await fits(page),'nothing runs off the side').toBe(true);

  await page.keyboard.press('Enter');
  const saved=panel.locator('[tabindex="-1"]');
  await expect(saved).toHaveText(t.yourMaximum.replace('{amount}',PRICE[locale]['300']));
  await expect(saved).toBeFocused();
  expect(sent.maximums).toEqual([expect.objectContaining({amount_minor:30000,fee_quote_id:QUOTE,expected_revision:1})]);
  expect(await fits(page),'nothing runs off the side').toBe(true);
 });
}
