import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import en from '../../../features/pricing/quote-en.json';
import ar from '../../../features/pricing/quote-ar.json';

/*
 * The offer form is one plain amount field for the watch the buyer came from.
 * An empty amount is caught in place without a request; the fee preview shows
 * the buyer the price, the buyer fee and the exact total, never the seller's
 * commission or net, and nothing asks for a reference or a revision.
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
const LISTING='2b3c4d5e-6f70-4a81-9b2c-3d4e5f6a7b8c';
const listing={id:LISTING,revision:3,status:'published',facts:{brand:'Omega',model:'Speedmaster Professional',currency:'USD',price_minor:500000,sale_mode:'offer'},is_demo:true};
const answers=(key:string,_address:URL,body:unknown)=>key===`GET ${api}/catalog/v1/listings/${LISTING}`?{body:listing}
 :key===`GET ${api}/orders/v1/listings/${LISTING}/availability`?{body:{listing_id:LISTING,status:'available',sale_mode:'seller_base'}}
 :key===`GET ${api}/pricing/v1/offers`?{body:{items:[]}}
 :key===`POST ${api}/pricing/v1/quotes`?{body:{...quote('7081a2b3-c4d5-4e6f-8071-8293a4b5c6d7',LISTING,3,(body as {price_minor:number}).price_minor),purpose:'offer',source:'sample',source_verified:false}}
 :undefined;

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en;
 test(`one amount field and the buyer's own fee lines in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const seen=await serve(page,true,answers);
  await page.goto(`/${locale}/offers?listing=${LISTING}`);
  const form=page.locator('[data-offer-compose]');
  await expect(form.getByRole('heading',{level:2,name:t.newOffer})).toBeVisible();
  await expect(form.getByRole('textbox'),'one field only').toHaveCount(1);
  const amount=form.getByRole('textbox',{name:t.amount});
  await expect(amount).toBeVisible();
  await expect(form.locator('button:disabled'),'no dead button').toHaveCount(0);

  await form.getByRole('button',{name:t.preview}).click();
  await expect(form.getByText(t.requiredFields,{exact:true}),'an empty amount is caught in place').toBeVisible();
  await expect(amount).toBeFocused();
  expect(seen.some(read=>read.key===`POST ${api}/pricing/v1/quotes`),'nothing is sent for an empty amount').toBe(false);

  await amount.fill('4500');
  await form.getByRole('button',{name:t.preview}).click();
  const fees=form.locator('.l14-fees');
  await expect(fees).toBeVisible();
  await expect(fees.locator('dt')).toHaveText([t.price,t.buyerFee,t.total]);
  await expect(fees.getByText(t.commission)).toHaveCount(0);
  await expect(fees.getByText(t.net)).toHaveCount(0);
  await expect(form.getByRole('button',{name:t.sendOffer})).toBeEnabled();
  const sent=seen.find(read=>read.key===`POST ${api}/pricing/v1/quotes`)?.body as Record<string,unknown>|undefined;
  expect(sent,'the preview is for the watch the buyer came from').toMatchObject({subject_id:LISTING,subject_revision:3,price_minor:450000,purpose:'offer',currency:'USD'});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'nothing runs off the side').toBe(true);
 });
}
