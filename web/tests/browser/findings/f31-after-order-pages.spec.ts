import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import {shot} from '../visual/shot';

/**
 * F31: deliveries show only recorded facts, and a retried receipt keeps the
 * same request key.
 */
const NOW=new Date('2026-11-30T10:00:00Z');
const BUYER='5b0f3c1e-2a4d-4e6f-8a9b-0c1d2e3f4a5b',SELLER='6c1f3c1e-2a4d-4e6f-8a9b-0c1d2e3f4a5c',ORDER='0e7c3f5a-6b1d-4c8e-9a2f-1d3b5c7e9f01',LISTING='9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const api='/api/web/v1';
const person=(id:string,role:string)=>({access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id,email:'person@example.test',display_name:'Test Person'},principal:{actor:{subject_id:id,session_id:'session-1',organization_id:null},roles:[role],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:`fingerprint-${role}`});
const watch={id:LISTING,revision:1,title:'Grand Seiko Spring Drive',brand:'Grand Seiko',model:'Spring Drive Chronograph GMT Limited Edition',location:'Beirut',price:{amount:'12000.00',currency:'USD'},photos:[]};
const handover={order_id:ORDER,listing_id:LISTING,order_revision:6,state:'handed_to_buyer',problem:null,received_at:null,closes_at:null,paid:true,private:false,action:'receipt',hold:null};

async function serve(page:Page,who:unknown,more:Record<string,{status?:number;body:unknown}>={}){
 await page.clock.setFixedTime(NOW);
 const answers:Record<string,{status?:number;body:unknown}>={
  [`POST ${api}/identity/v1/accounts/refresh`]:{body:who},
  [`GET ${api}/orders/v1/order-handovers`]:{body:{items:[{order_id:ORDER,listing_id:LISTING,buying:true,state:'handed_to_buyer'}]}},
  [`GET ${api}/orders/v1/order-handovers/${ORDER}`]:{body:handover},
  [`GET ${api}/catalog/v1/discovery/watches/${LISTING}`]:{body:watch},
  ...more,
 };
 await page.route('**/api/**',async route=>{
  const answer=answers[`${route.request().method()} ${new URL(route.request().url()).pathname}`]??{status:503,body:{error:{code:'unavailable',request_id:'support-test'}}};
  await route.fulfill({status:answer.status??200,contentType:'application/json',body:JSON.stringify(answer.body)});
 });
}
async function picture(page:Page,name:string){
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'nothing runs off the side').toBe(true);
 await shot(page,name,{fullPage:true});
}

for(const viewport of [{width:1440,height:900},{width:390,height:844}])for(const {locale,theme} of PREFERENCES){
 test.describe(`${viewport.width} ${locale} ${theme}`,()=>{
  test.use({viewport});
  const name=(part:string)=>`${part}-${viewport.width}-${locale}-${theme}`;
  const heading=(page:Page)=>page.getByRole('heading',{name:/Spring Drive/}).first();
  test('a buyer reaches a delivery',async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   await serve(page,person(BUYER,'buyer'));
   await page.goto(`/${locale}/deliveries`);
   await expect(heading(page)).toBeVisible();
   await picture(page,name('deliveries'));
   await page.locator(`main a[href="/${locale}/deliveries/${ORDER}"]`).click();
   await expect(page.locator('form.orders-form')).toBeVisible();
   await expect(heading(page)).toBeVisible();
   await picture(page,name('delivery'));
  });
 });
}

test('a receipt whose answer was lost is retried with the same key',async({page})=>{
 await serve(page,person(BUYER,'buyer'));
 const sent:{key:string|undefined;body:Record<string,unknown>}[]=[];
 await page.route(`**${api}/orders/v1/order-handovers/${ORDER}/buyer-receipts`,async route=>{
  sent.push({key:route.request().headers()['idempotency-key'],body:route.request().postDataJSON()});
  await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:{code:'unavailable',request_id:'support-test'}})});
 });
 await page.goto(`/en/deliveries/${ORDER}`);
 await page.getByRole('button',{name:'Confirm receipt'}).click();
 await expect(page.getByText('Fill in the watch, condition, place, and a real date and time.')).toBeVisible();
 await page.getByLabel('Watch (brand, model, reference)').fill('Grand Seiko SBGC201');
 await page.getByLabel('Condition',{exact:true}).fill('Unworn');
 await page.getByLabel('Place',{exact:true}).fill('Beirut');
 for(let attempt=1;attempt<=2;attempt++){
  await page.getByRole('button',{name:'Confirm receipt'}).click();
  await expect.poll(()=>sent.length).toBe(attempt);
  await expect(page.getByText('The record is not confirmed. Try again; it will not be saved twice.')).toBeVisible();
 }
 expect(sent[1]).toEqual(sent[0]);
 expect(sent[0].key).toBeTruthy();
 expect(sent[0].body).toMatchObject({expected_revision:6,matches:'yes',accessories:[],occurred_at:'2026-11-30T10:00:00.000Z'});
});

test('a held delivery explains why and offers no handover form',async({page})=>{
 await serve(page,person(SELLER,'dealer'),{[`GET ${api}/orders/v1/order-handovers/${ORDER}`]:{body:{...handover,state:'awaiting_handover',action:null,hold:'cancellation_hold'}}});
 await page.goto(`/en/deliveries/${ORDER}`);
 await expect(page.getByText('A cancellation is being reviewed for this order, so the watch cannot move now.')).toBeVisible();
 await expect(page.locator('form.orders-form')).toHaveCount(0);
});
