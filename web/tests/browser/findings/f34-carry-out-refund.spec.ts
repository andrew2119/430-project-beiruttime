import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import {shot} from '../visual/shot';

/**
 * F34: the assigned team member carries out a due refund after a second confirming press.
 */
const NOW=new Date('2026-11-30T10:00:00Z');
const OPERATOR='7c1e9a4b-3d2f-4b6a-8e5c-2f4a6b8c0d1e',LISTING='9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const FIRST='0e7c3f5a-6b1d-4c8e-9a2f-1d3b5c7e9f01',SECOND='1f8d4a6b-7c2e-4d9f-8b3a-2e4c6d8f0a12';
const api='/api/web/v1';
const who={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:OPERATOR,email:'person@example.test',display_name:'Test Person'},principal:{actor:{subject_id:OPERATOR,session_id:'session-1',organization_id:null},roles:['operator'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-operator'};
const watch={id:LISTING,revision:1,title:'Grand Seiko Spring Drive',brand:'Grand Seiko',model:'Spring Drive Chronograph GMT Limited Edition',location:'Beirut',price:{amount:'12000.00',currency:'USD'},photos:[]};
const returned={order_id:FIRST,listing_id:LISTING,order_revision:7,reason:'returned',amount_minor:1200000,since:'2026-11-30T08:00:00Z'};
const cancelled={order_id:SECOND,listing_id:LISTING,order_revision:4,reason:'cancelled',amount_minor:860000,since:'2026-11-29T15:30:00Z'};
type Sent={path:string;body:string;key:string|undefined};
async function serve(page:Page,refusal?:string,names={ready:true}){
 await page.clock.setFixedTime(NOW);
 const sent:Sent[]=[];
 let due=[cancelled,returned];
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname,call=`${request.method()} ${path}`;
  let status=200,body:unknown;
  if(call===`POST ${api}/identity/v1/accounts/refresh`)body=who;
  else if(names.ready&&call===`GET ${api}/catalog/v1/discovery/watches/${LISTING}`)body=watch;
  else if(call===`GET ${api}/orders/v1/refunds`)body={simulated:true,items:[],due};
  else if(call===`POST ${api}/orders/v1/refunds/${SECOND}`){
   sent.push({path,body:request.postData()??'',key:request.headers()['idempotency-key']});
   due=[returned];
   if(refusal){status=409;body={error:{code:refusal,request_id:'support-test'}};}
   else body={state:'confirmed',revision:5};
  }else{status=503;body={error:{code:'unavailable',request_id:'support-test'}};}
  await route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
 });
 return sent;
}
async function picture(page:Page,name:string){
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'nothing runs off the side').toBe(true);
 await shot(page,name,{fullPage:true});
}
const words={
 en:{heading:'Refunds to carry out',start:/^Refund the buyer/,confirm:'Confirm refund',done:'Refund recorded. The order now shows it as refunded.'},
 ar:{heading:'مبالغ بانتظار ردّها',start:/^رد المبلغ إلى المشتري/,confirm:'تأكيد الرد',done:'سُجّل رد المبلغ. يظهر الطلب الآن على أن مبلغه رُدّ.'},
} as const;

for(const viewport of [{width:1440,height:900},{width:390,height:844}])for(const {locale,theme} of PREFERENCES){
 test.describe(`${viewport.width} ${locale} ${theme}`,()=>{
  test.use({viewport});
  const name=(part:string)=>`${part}-${viewport.width}-${locale}-${theme}`;
  test('the assigned team member refunds a buyer after confirming',async({page,context,baseURL})=>{
   const t=words[locale as keyof typeof words];
   await chooseTheme(context,baseURL!,theme);
   const sent=await serve(page);
   await page.goto(`/${locale}/refunds`);
   await expect(page.getByRole('heading',{name:t.heading})).toBeVisible();
   await expect(page.locator('.orders-row')).toHaveCount(2);
   await expect(page.getByRole('heading',{name:/Spring Drive/})).toHaveCount(2);
   await expect(page.locator('main')).not.toContainText(SECOND);
   await picture(page,name('refunds-due'));
   await page.getByRole('button',{name:t.start}).first().click();
   await expect(page.getByRole('button',{name:t.confirm})).toBeVisible();
   expect(sent,'the first press sends nothing').toHaveLength(0);
   await picture(page,name('refunds-due-confirm'));
   await page.getByRole('button',{name:t.confirm}).click();
   await expect(page.getByText(t.done,{exact:true})).toBeVisible();
   await expect(page.locator('.orders-row')).toHaveCount(1);
   expect(sent).toHaveLength(1);
   expect(JSON.parse(sent[0].body)).toEqual({expected_revision:4});
   expect(sent[0].key).toBeTruthy();
   await picture(page,name('refunds-due-done'));
  });
 });
}

test('a refund the record no longer allows says the order changed',async({page})=>{
 await serve(page,'refund_not_due');
 await page.goto('/en/refunds');
 await page.getByRole('button',{name:words.en.start}).first().click();
 await page.getByRole('button',{name:words.en.confirm}).click();
 await expect(page.getByText('This order changed. Check the list again.',{exact:true})).toBeVisible();
 await expect(page.locator('.orders-row')).toHaveCount(1);
});

test('a refund waits until the watch can be named',async({page})=>{
 const names={ready:false},sent=await serve(page,undefined,names);
 await page.goto('/en/refunds');
 await expect(page.getByText('The watch name could not be loaded, so this refund is waiting.',{exact:true})).toHaveCount(2);
 for(const button of await page.getByRole('button',{name:words.en.start}).all())await expect(button).toBeDisabled();
 names.ready=true;
 await page.getByRole('button',{name:'Try again'}).first().click();
 await expect(page.getByRole('heading',{name:/Spring Drive/})).toHaveCount(2);
 await expect(page.getByRole('button',{name:words.en.start}).first()).toBeEnabled();
 expect(sent).toHaveLength(0);
});
