import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import {shot} from '../visual/shot';

/**
 * F28: a buyer asks to return a watch, the assigned person decides, and the shop
 * records what actually came back. No step claims money moved.
 */
const NOW=new Date('2026-11-30T10:00:00Z');
const BUYER='5b0f3c1e-2a4d-4e6f-8a9b-0c1d2e3f4a5b',STAFF='6c1f3c1e-2a4d-4e6f-8a9b-0c1d2e3f4a5c',ORDER='0e7c3f5a-6b1d-4c8e-9a2f-1d3b5c7e9f01',LISTING='9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',SHOP='1b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d';
const api='/api/web/v1';
const person=(id:string,role:string,permissions:string[]=[])=>{
 const organizations=permissions.length?[SHOP]:[];
 return {access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id,email:'person@example.test',display_name:'Test Person'},principal:{actor:{subject_id:id,session_id:'session-1',organization_id:null},roles:[role],permissions:[],organizations,organization_grants:organizations.map(organization_id=>({organization_id,roles:[role],permissions}))},access_fingerprint:`fingerprint-${role}`};
};
const watch={id:LISTING,revision:1,title:'Grand Seiko Spring Drive',brand:'Grand Seiko',model:'Spring Drive Chronograph GMT Limited Edition',location:'Beirut',price:{amount:'12000.00',currency:'USD'},photos:[]};
const record={order_id:ORDER,listing_id:LISTING,order_revision:7,state:'none',buying:true,reviewing:false,reason:null,decision_reason:null,requested_at:null,received_at:null,problem:null,sent_accessories:[],refund:null,action:'request',hold:null};
const asked={...record,reason:'The strap does not fit',requested_at:'2026-11-29T09:00:00Z'};
const viewers=[
 {key:'ask',who:person(BUYER,'buyer'),query:'',answer:record,button:{en:'Send request',ar:'إرسال الطلب'}},
 {key:'decide',who:person(STAFF,'operator'),query:'',answer:{...asked,state:'requested',buying:false,reviewing:true,action:'decide'},button:{en:'Allow return',ar:'الموافقة على الإرجاع'}},
 {key:'receive',who:person(STAFF,'dealer',['business.stock.write']),query:`?organization_id=${SHOP}`,answer:{...record,state:'permitted',buying:false,requested_at:asked.requested_at,sent_accessories:['Box','Warranty card'],action:'receive'},button:{en:'Record return',ar:'تسجيل الإرجاع'}},
 {key:'done',who:person(BUYER,'buyer'),query:'',answer:{...asked,state:'received',decision_reason:'Within the agreed terms',received_at:'2026-11-30T08:30:00Z',action:null},button:null},
] as const;

async function serve(page:Page,who:unknown,answer:unknown){
 await page.clock.setFixedTime(NOW);
 const answers:Record<string,unknown>={
  [`POST ${api}/identity/v1/accounts/refresh`]:who,
  [`GET ${api}/orders/v1/order-returns`]:{items:[{order_id:ORDER,listing_id:LISTING,buying:true,state:'none'}]},
  [`GET ${api}/orders/v1/order-returns/${ORDER}`]:answer,
  [`GET ${api}/catalog/v1/discovery/watches/${LISTING}`]:watch,
 };
 await page.route('**/api/**',async route=>{
  const found=answers[`${route.request().method()} ${new URL(route.request().url()).pathname}`];
  await route.fulfill({status:found?200:503,contentType:'application/json',body:JSON.stringify(found??{error:{code:'unavailable',request_id:'support-test'}})});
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
  test('a buyer reaches a return',async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   await serve(page,person(BUYER,'buyer'),record);
   await page.goto(`/${locale}/returns`);
   await expect(heading(page)).toBeVisible();
   await picture(page,name('returns'));
   await page.locator(`main a[href="/${locale}/returns/${ORDER}"]`).click();
   await expect(page.locator('form.orders-form')).toBeVisible();
  });
  for(const viewer of viewers){
   test(`a return seen at the step: ${viewer.key}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);
    await serve(page,viewer.who,viewer.answer);
    await page.goto(`/${locale}/returns/${ORDER}${viewer.query}`);
    await expect(heading(page)).toBeVisible();
    if(viewer.button)await expect(page.getByRole('button',{name:viewer.button[locale]})).toBeVisible();
    else await expect(page.locator('form.orders-form')).toHaveCount(0);
    await picture(page,name(`return-${viewer.key}`));
   });
  }
 });
}

test('a return cannot be saved before the watch has been compared',async({page})=>{
 const receiving=viewers.find(viewer=>viewer.key==='receive')!;
 await serve(page,receiving.who,receiving.answer);
 await page.goto(`/en/returns/${ORDER}${receiving.query}`);
 await page.getByRole('button',{name:receiving.button!.en}).click();
 await expect(page.getByText('Say whether the watch matches before saving.')).toBeVisible();
});

test('a request whose answer was lost is retried with the same key',async({page})=>{
 await serve(page,person(BUYER,'buyer'),record);
 const sent:{key:string|undefined;body:Record<string,unknown>}[]=[];
 await page.route(`**${api}/orders/v1/order-returns/${ORDER}/requests`,async route=>{
  sent.push({key:route.request().headers()['idempotency-key'],body:route.request().postDataJSON()});
  await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:{code:'unavailable',request_id:'support-test'}})});
 });
 await page.goto(`/en/returns/${ORDER}`);
 await page.getByRole('button',{name:'Send request'}).click();
 await expect(page.getByText('Write a reason of up to 1,000 characters.')).toBeVisible();
 await page.getByLabel('Why do you want to return it?').fill('The strap does not fit');
 for(let attempt=1;attempt<=2;attempt++){
  await page.getByRole('button',{name:'Send request'}).click();
  await expect.poll(()=>sent.length).toBe(attempt);
  await expect(page.getByText('The record is not confirmed. Try again; it will not be saved twice.')).toBeVisible();
 }
 expect(sent[1]).toEqual(sent[0]);
 expect(sent[0].key).toBeTruthy();
 expect(sent[0].body).toEqual({expected_revision:7,reason:'The strap does not fit'});
});
