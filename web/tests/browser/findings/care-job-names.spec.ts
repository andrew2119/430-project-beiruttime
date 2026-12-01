import {expect,test,type Page} from '@playwright/test';
import {listing,openWatches,serveCatalog} from '../fixtures/catalog';

/*
 * A care job (servicing or customization) is an order on the customer's own
 * watch. Its listing id stands in for that watch and is never in the catalog,
 * so the buyer's pages name it by its kind, its shop and the shop's diagnosis
 * from the repair quote, never as an unnamed watch, never with a link to a
 * watch page that does not exist, and never as a reserved watch for sale.
 * Every record here is sample data.
 */

const NOW=new Date('2026-12-01T10:00:00Z');
const at=(hours:number)=>new Date(NOW.getTime()+hours*3_600_000).toISOString();
const api='/api/web/v1',orders=`${api}/orders/v1`,catalog=`${api}/catalog/v1/discovery/watches`;
const BUYER='5b0f3c1e-2a4d-4e6f-8a9b-0c1d2e3f4a5b';
const JOB='0e7c3f5a-6b1d-4c8e-9a2f-1d3b5c7e9f01';
// The stand-in listing a care job carries; the catalog has never heard of it.
const STAND_IN='9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const SHOP='8192a3b4-c5d6-4e7f-8091-a2b3c4d5e6f7';
const QUOTE='c5d6e7f8-091a-42b3-84d5-e6f708192a3b';
const SHOP_NAME='Sample Care Shop';
const DIAGNOSIS='A full service and a new crown seal.';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Sample Buyer'},
 principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const order={id:JOB,watch_id:'1f2e3d4c-5b6a-4978-8a6b-5c4d3e2f1a0b',listing_id:STAND_IN,quote_id:QUOTE,order_kind:'service_job',is_demo:true,buyer_id:BUYER,
 seller_id:'2a3b4c5d-6e7f-4809-9a1b-2c3d4e5f6a7b',organization_id:SHOP,state:'awaiting_payment',revision:2,currency:'USD',total_minor:9500,deadline:at(24),
 notified_at:NOW.toISOString(),initiation_extended_until:null,payment_method:null,payment_authority:false};
const reservation={reservation_id:JOB,listing_id:STAND_IN,buyer_id:BUYER,state:'awaiting_payment',total_minor:9500,currency:'USD',revision:2,expires_at:at(24),is_demo:true,order_kind:'service_job'};
const workspace={version:1,as_of:NOW.toISOString(),final_results_available:false,bids:{state:'available',items:[],next_cursor:null},
 reservations:{state:'available',next_cursor:null,items:[{reservation_id:JOB,listing_id:STAND_IN,state:'awaiting_payment',total_minor:9500,currency:'USD',revision:2,expires_at:at(24),is_demo:true,order_kind:'service_job',next_action:{kind:'review_reservation',href:`/checkout/${JOB}`},payment_available:false,delivery_available:false}]}};
const quote={id:QUOTE,revision:1,kind:'repair',buyer_id:BUYER,organization_id:SHOP,diagnosis:DIAGNOSIS,currency:'USD',lines:[],state:'accepted',decision:null};

const words={
 en:{name:`Service job at ${SHOP_NAME}`,held:'Your reserved watch',viewWatch:'View the watch',unlisted:'Watch no longer listed',pay:'Pay now'},
 ar:{name:`طلب خدمة لدى ${SHOP_NAME}`,held:'ساعتك المحجوزة',viewWatch:'عرض الساعة',unlisted:'الساعة لم تعد',pay:'ادفع الآن'},
} as const;

/** Signs the buyer in and answers the pages' own reads; the stand-in listing is unknown, and anything else is an outage. */
async function serve(page:Page){
 const asked:string[]=[];
 await page.clock.setFixedTime(NOW);
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
  asked.push(path);
  const body=key===`POST ${api}/identity/v1/accounts/refresh`?session
   :key===`GET ${api}/communications/v1/buyer-workspace`?workspace
   :key===`GET ${orders}/me/reservations`?{items:[reservation],next_cursor:null}
   :key===`GET ${orders}/orders`?{items:[order]}
   :key===`GET ${orders}/orders/${JOB}`?{order,history:[]}
   :key===`GET ${api}/identity/v1/businesses/${SHOP}`?{id:SHOP,public_name:SHOP_NAME}
   :key===`GET ${api}/pricing/v1/repair-quotes/${QUOTE}`?quote
   :undefined;
  const missing=path.startsWith(`${catalog}/${STAND_IN}`);
  await route.fulfill({status:body?200:missing?404:503,contentType:'application/json',
   body:JSON.stringify(body??{error:{code:missing?'not_found':'unavailable',request_id:'care-job-names'}})});
 });
 return asked;
}

for(const locale of ['en','ar'] as const){
 const w=words[locale];

 test(`a care job is not shown as a reserved watch on the watches page in ${locale}`,async({page})=>{
  await serve(page);
  await serveCatalog(page,[listing(1)]);
  await openWatches(page,`/${locale}/watches`);
  await expect(page.locator('.discovery-listing')).toHaveCount(1);
  await expect(page.locator('.discovery-held')).toHaveCount(0);
  await expect(page.getByText(w.held)).toHaveCount(0);
  await expect(page.locator(`a[href*="${STAND_IN}"]`)).toHaveCount(0);
 });

 test(`My buying names a care job by its kind, shop and diagnosis in ${locale}`,async({page})=>{
  await serve(page);
  await page.goto(`/${locale}/buyer`);
  const row=page.locator('.buyer-activity-row');
  await expect(row).toHaveCount(1);
  await expect(row.getByRole('heading',{name:w.name})).toBeVisible();
  await expect(row.getByText(DIAGNOSIS)).toBeVisible();
  await expect(row.getByText(w.viewWatch,{exact:true})).toHaveCount(0);
  await expect(row.locator(`a[href*="/watches/"]`)).toHaveCount(0);
  await expect(row.locator(`a[href="/${locale}/checkout/${JOB}"]`)).toHaveCount(1);
 });

 test(`Reservations names a care job by its kind, shop and diagnosis in ${locale}`,async({page})=>{
  await serve(page);
  await page.goto(`/${locale}/checkout`);
  const row=page.locator('.checkout-reservation');
  await expect(row).toHaveCount(1);
  await expect(row.getByRole('heading',{name:w.name})).toBeVisible();
  await expect(row.getByText(DIAGNOSIS)).toBeVisible();
  await expect(row.getByText(w.unlisted)).toHaveCount(0);
  await expect(row.getByRole('link',{name:`${w.pay}: ${w.name}`})).toHaveAttribute('href',`/${locale}/checkout/${JOB}`);
 });

 test(`an Orders card names a care job by its kind, shop and diagnosis and never asks the catalog in ${locale}`,async({page})=>{
  const asked=await serve(page);
  await page.goto(`/${locale}/orders`);
  const row=page.locator('.orders-row');
  await expect(row).toHaveCount(1);
  await expect(row.getByRole('heading',{name:w.name})).toBeVisible();
  await expect(row.getByText(DIAGNOSIS)).toBeVisible();
  expect(asked.filter(path=>path.includes(STAND_IN))).toEqual([]);
 });
}
