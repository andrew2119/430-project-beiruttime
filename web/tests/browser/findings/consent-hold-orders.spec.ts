import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/*
 * A buyer withdrew consent for a customization, so the care job is on hold.
 * The buyer's Orders list and the order page say why, in plain words in both
 * languages and both themes, beside the ordinary state word, never a raw code.
 * Every record here is sample data.
 */

const NOW=new Date('2026-12-01T10:00:00Z');
const api='/api/web/v1',orders=`${api}/orders/v1`;
const BUYER='5b0f3c1e-2a4d-4e6f-8a9b-0c1d2e3f4a5b';
const JOB='0e7c3f5a-6b1d-4c8e-9a2f-1d3b5c7e9f01';
const SHOP='8192a3b4-c5d6-4e7f-8091-a2b3c4d5e6f7';
const QUOTE='c5d6e7f8-091a-42b3-84d5-e6f708192a3b';
const SINCE='2026-12-01T08:30:00Z';
const WORDS={
 en:{hold:'On hold: consent for this request was withdrawn. Nothing is cancelled or refunded.'},
 ar:{hold:'متوقف: سُحبت الموافقة على هذا الطلب. لم يُلغَ أو يُسترد أي شيء.'},
} as const;
const RAW=/consent_withdrawn|work_held|hold_kind|undefined|\[object/;
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Sample Buyer'},
 principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const order={id:JOB,watch_id:'1f2e3d4c-5b6a-4978-8a6b-5c4d3e2f1a0b',listing_id:'9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',quote_id:QUOTE,order_kind:'customization_job',is_demo:true,buyer_id:BUYER,
 seller_id:'2a3b4c5d-6e7f-4809-9a1b-2c3d4e5f6a7b',organization_id:SHOP,state:'paid_held',revision:3,currency:'USD',total_minor:18000,deadline:null,
 notified_at:NOW.toISOString(),initiation_extended_until:null,payment_method:'card',payment_authority:false,hold_kind:'consent_withdrawn',held_since:SINCE};
const record={order_id:JOB,listing_id:null,simulated:true,waiting_on:'seller',next_step:'not_recorded',milestones:[{kind:'paid',at:'2026-11-30T07:00:00Z'}],money_status:'none',role:'buyer',receipt:null};

async function serve(page:Page){
 await page.clock.setFixedTime(NOW);
 await page.route('**/api/**',async route=>{
  const request=route.request(),key=`${request.method()} ${new URL(request.url()).pathname}`;
  const body=key===`POST ${api}/identity/v1/accounts/refresh`?session
   :key===`GET ${orders}/orders`?{items:[order]}
   :key===`GET ${orders}/orders/${JOB}`?{order,history:[]}
   :key===`GET ${orders}/orders/${JOB}/record`?record
   :key===`GET ${api}/identity/v1/businesses/${SHOP}`?{id:SHOP,public_name:'Sample Atelier'}
   :undefined;
  await route.fulfill({status:body?200:503,contentType:'application/json',body:JSON.stringify(body??{error:{code:'unavailable',request_id:'finding-test'}})});
 });
}

for(const {locale,theme} of PREFERENCES){
 test.describe(`consent hold on the orders pages, ${locale}, ${theme}`,()=>{
  test.beforeEach(async({context,baseURL})=>{await chooseTheme(context,baseURL!,theme);});

  test('the orders list row gives the consent reason',async({page})=>{
   await serve(page);
   await page.goto(`/${locale}/orders`);
   const row=page.locator('main .orders-row');
   await expect(row).toHaveCount(1);
   await expect(row.getByText(WORDS[locale].hold,{exact:true})).toBeVisible();
   await expect(row).not.toContainText(RAW);
  });

  test('the order page gives the consent reason',async({page})=>{
   await serve(page);
   await page.goto(`/${locale}/orders/${JOB}`);
   const main=page.locator('main');
   await expect(main.getByText(WORDS[locale].hold,{exact:true})).toBeVisible();
   await expect(main).not.toContainText(RAW);
  });
 });
}
