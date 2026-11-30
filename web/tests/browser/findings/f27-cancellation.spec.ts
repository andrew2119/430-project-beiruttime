import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import {shot} from '../visual/shot';

/**
 * F27: a customer asks to cancel and reads the real answer: an unpaid
 * reservation released, a payment held for a decision, or a watch awaited back.
 */
const NOW=new Date('2026-11-30T10:00:00Z');
const BUYER='5b0f3c1e-2a4d-4e6f-8a9b-0c1d2e3f4a5b',SELLER='6c1f3c1e-2a4d-4e6f-8a9b-0c1d2e3f4a5c',ORDER='0e7c3f5a-6b1d-4c8e-9a2f-1d3b5c7e9f01',LISTING='9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const api='/api/web/v1';
const buyer={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'person@example.test',display_name:'Test Person'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-buyer'};
const watch={id:LISTING,revision:1,title:'Grand Seiko Spring Drive',brand:'Grand Seiko',model:'Spring Drive Chronograph GMT Limited Edition',location:'Beirut',price:{amount:'12000.00',currency:'USD'},photos:[]};
const answers=[
 {key:'released',order:'awaiting_payment',state:'accepted',reason:null,completed:true,en:'Your reservation is cancelled and the watch was released.',ar:'أُلغي حجزك وحُرّرت الساعة.'},
 {key:'held',order:'paid_held',state:'pending',reason:'decision_required',completed:false,en:'Someone on our team needs to decide on your request.',ar:'يجب أن يقرّر أحد أفراد فريقنا بشأن طلبك.'},
 {key:'return',order:'paid_held',state:'pending',reason:'return_pending',completed:false,en:'We are waiting for the watch and its accessories to come back.',ar:'ننتظر عودة الساعة وملحقاتها.'},
] as const;

async function serve(page:Page,answer:(typeof answers)[number]){
 await page.clock.setFixedTime(NOW);
 const order={id:ORDER,watch_id:'watch-1',listing_id:LISTING,quote_id:'quote-1',is_demo:true,buyer_id:BUYER,seller_id:SELLER,organization_id:null,state:answer.order,revision:5,currency:'USD',total_minor:1236000,deadline:null,payment_authority:false};
 const reads:Record<string,unknown>={
  [`POST ${api}/identity/v1/accounts/refresh`]:buyer,
  [`GET ${api}/orders/v1/orders`]:{items:[order]},
  [`GET ${api}/catalog/v1/discovery/watches/${LISTING}`]:watch,
 };
 await page.route('**/api/**',async route=>{
  const asked=`${route.request().method()} ${new URL(route.request().url()).pathname}`;
  if(asked===`POST ${api}/orders/v1/cancellations`){
   const sent=route.request().postDataJSON() as {operation_id:string;subject_id:string;watch_id:string};
   await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({operation_id:sent.operation_id,subject_id:sent.subject_id,watch_id:sent.watch_id,state:answer.state,pending_reason:answer.reason,refundable_minor:0,completed:answer.completed,next_review_at:answer.completed?null:'2026-12-01T10:00:00Z'})});
   return;
  }
  const found=reads[asked];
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
  for(const answer of answers){
   test(`a cancellation request answered: ${answer.key}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);
    await serve(page,answer);
    await page.goto(`/${locale}/cancellations`);
    await expect(page.getByText(watch.model).first()).toBeVisible();
    await page.locator('.checkout-choices').getByRole('radio').first().click();
    await page.locator('textarea[name="reason"]').fill(locale==='ar'?'غيّرت رأيي':'I changed my mind');
    if(answer.key==='released')await picture(page,`cancellation-request-${viewport.width}-${locale}-${theme}`);
    await page.locator('form.checkout-form button[type="submit"]').click();
    await expect(page.getByText(answer[locale])).toBeVisible();
    await picture(page,`cancellation-${answer.key}-${viewport.width}-${locale}-${theme}`);
   });
  }
 });
}
