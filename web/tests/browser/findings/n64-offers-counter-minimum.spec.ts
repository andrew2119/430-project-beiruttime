import {expect,test,type Locator,type Page,type TestInfo} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import {openAtRest} from '../visual/at-rest';
import en from '../../../features/pricing/quote-en.json';
import ar from '../../../features/pricing/quote-ar.json';
import accountEn from '../../../features/identity/en.json';
import accountAr from '../../../features/identity/ar.json';

/*
 * The offers page explains the terms before sign-in, lets a seller answer with one
 * higher price and keep a private minimum per watch, and lets the buyer see the
 * exact fees on a counter price before accepting it.
 */

const NOW=new Date('2026-11-28T10:00:00Z');
/* What Pricing accepts as an operation key. */
const OPERATION_KEY=/^[A-Za-z0-9_-]{8,128}$/;
/* The accepted wording, kept here so a renamed label fails. */
const ACCEPTED={
 en:{how:'How offers work',badgeAgreed:'Agreed at the counter price',counterStart:'Send a counter price',counterAmount:'Your counter price (USD)',tooLow:/Enter a price higher than/,counterSend:'Send counter price',sent:'Counter price sent',answer:'Your answer needed',minOpen:'Set minimums',minEdit:'Set minimum',minAmount:'Private minimum (USD)',minSave:'Save minimum',minSaved:'Private minimum saved.',minUnset:'No private minimum is set.',minCurrent:/Private minimum now:/,fees:'Review counter price fees',accept:'Accept counter price',decline:'Decline counter price',fee:'144.00 USD',payable:'4,944.00 USD',answerBy:'30 Nov 2026, 12:00 PM Beirut'},
 ar:{how:'كيف تعمل العروض',badgeAgreed:'اتُّفق على السعر المقابل',counterStart:'إرسال سعر مقابل',counterAmount:'سعرك المقابل (USD)',tooLow:/أدخل سعرًا أعلى من/,counterSend:'إرسال السعر المقابل',sent:'أُرسل السعر المقابل',answer:'مطلوب ردك',minOpen:'تحديد الحدود',minEdit:'تحديد الحد الأدنى',minAmount:'الحد الأدنى الخاص (USD)',minSave:'حفظ الحد الأدنى',minSaved:'حُفظ الحد الأدنى الخاص.',minUnset:'لا يوجد حد أدنى خاص.',minCurrent:/الحد الأدنى الخاص الآن:/,fees:'مراجعة رسوم السعر المقابل',accept:'قبول السعر المقابل',decline:'رفض السعر المقابل',fee:'١٤٤٫٠٠ USD',payable:'٤٬٩٤٤٫٠٠ USD',answerBy:'٣٠ تشرين الثاني ٢٠٢٦، ١٢:٠٠ م بتوقيت بيروت'},
};
const api='/api/web/v1';
const BUYER='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const SELLER='5e3d2c1b-0a9f-4b8c-9d7e-6f5a4b3c2d1e';
const LISTING='2b3c4d5e-6f70-4a81-9b2c-3d4e5f6a7b8c';
const OFFER='91a2b3c4-d5e6-4f70-8192-a3b4c5d6e7f8';
const AGREED='a2b3c4d5-e6f7-4081-92a3-b4c5d6e7f809';
const ORDER='b3c4d5e6-f708-4192-a3b4-c5d6e7f8091a';
const PREVIEW='7081a2b3-c4d5-4e6f-8071-8293a4b5c6d7';

type Role='buyer'|'seller';
const session=(role:Role)=>{
 const id=role==='buyer'?BUYER:SELLER;
 return {access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id,email:`${role}@example.test`,display_name:`Test ${role}`},principal:{actor:{subject_id:id,session_id:'session-1',organization_id:null},roles:[role==='buyer'?'buyer':'private_seller'],permissions:role==='seller'?['identity.listings.publish']:[],organizations:[],organization_grants:[]},access_fingerprint:`scope-${role}`};
};
const quote=(id:string,price:number)=>({id,owner_id:BUYER,subject_id:LISTING,subject_revision:3,purpose:'offer',currency:'USD',price_minor:price,schedule_id:'usd-v2',source:'sample',source_verified:false,revision:1,minor_unit_exponent:2,buyer_fee_minor:price*3/100,seller_commission_minor:price*5/100,seller_net_minor:price*95/100,shipping_minor:0,tax_minor:0,payable_minor:price*103/100,sample:true,created_at:'2026-11-28T09:00:00Z',expires_at:'2026-11-28T10:15:00Z',reviewed_at:null,rounding:'half_up',fx:null,commission_basis:'price_excluding_buyer_fee_shipping_tax',policy:{revision:2,buyer_fee_bps:300,seller_commission_bps:500,shipping:'sample_zero',tax:'sample_zero',fx:'not_applied',currency_exponents:{USD:2,LBP:2}}});
const offer=(more:Record<string,unknown>={})=>({id:OFFER,listing_id:LISTING,listing_revision:3,revision:1,buyer_id:BUYER,seller_id:SELLER,organization_id:null,state:'open',expires_at:'2026-11-30T09:00:00Z',quote:quote('6f708192-a3b4-4c5d-8e6f-708192a3b4c5',450000),order_id:null,counter_minor:null,counter_expires_at:null,...more});
/* The two deadlines differ, so the page has to show the counter price's own one. */
const countered=(more:Record<string,unknown>={})=>offer({revision:2,counter_minor:480000,counter_expires_at:'2026-11-30T10:00:00Z',...more});
const listing={id:LISTING,revision:3,status:'published',facts:{brand:'Omega',model:'Speedmaster Professional',currency:'USD',price_minor:500000,sale_mode:'offer'},is_demo:true};

type Sent={key:string;body:unknown;operation:string|undefined};
/** Signs the person in (or leaves a guest signed out) and keeps what the page saved; anything else is an outage. */
async function serve(page:Page,role:Role|null,refused=false,denied=false){
 const sent:Sent[]=[];
 let rows:unknown[]=role==='buyer'?[countered()]:[offer()],minimum:number|null=null,reviewed=false,blocks=0;
 await page.clock.setFixedTime(NOW);
 await page.route('**/api/**',async route=>{
  const request=route.request(),address=new URL(request.url()),key=`${request.method()} ${address.pathname}`;
  const body=request.postData()?JSON.parse(request.postData()!):undefined;
  sent.push({key,body,operation:request.headers()['idempotency-key']});
  const answer=():{status?:number;body:unknown}=>{
   if(key===`POST ${api}/identity/v1/accounts/refresh`)return role?{body:session(role)}:{status:401,body:{error:{code:'unauthenticated',request_id:'finding-test'}}};
   if(role){
    if(key===`GET ${api}/pricing/v1/offers`)return {body:{items:rows}};
    if(key===`GET ${api}/catalog/v1/listings/${LISTING}`)return {body:listing};
    /* The watch is on the older page of the seller's listings. */
    if(key===`GET ${api}/catalog/v1/seller/listings`)return {body:address.searchParams.get('before')==='older'?{items:[listing],next_cursor:null}:{items:[],next_cursor:'older'}};
    if(key===`GET ${api}/pricing/v1/offers/minimum/${LISTING}`)return {body:{listing_id:LISTING,minimum_minor:minimum}};
    if(key===`PUT ${api}/pricing/v1/offers/minimum/${LISTING}`){minimum=(body as {minimum_minor:number|null}).minimum_minor;return {body:{status:'succeeded',code:'minimum_saved'}};}
    if(key===`POST ${api}/pricing/v1/offers/${OFFER}/counter`){rows=[countered()];return {body:{status:'succeeded',offer:countered()}};}
    if(key===`POST ${api}/pricing/v1/quotes`)return {body:quote(PREVIEW,(body as {price_minor:number}).price_minor)};
    if(key===`POST ${api}/pricing/v1/quotes/${PREVIEW}/review`){reviewed=true;return {body:{}};}
    /* The first block's answer is lost; everything after it is answered. */
    if(key===`POST ${api}/pricing/v1/offers/${OFFER}/block`&&++blocks>1)return {body:{status:'succeeded'}};
    if(key===`POST ${api}/pricing/v1/offers/${OFFER}/unblock`)return {body:{status:'succeeded'}};
    if(key===`POST ${api}/pricing/v1/offers/${OFFER}/counter/accept`){
     if(refused||!reviewed)return {status:409,body:{error:{code:'fee_review_required',request_id:'finding-test'}}};
     /* The list does not change here, so only the answer itself can take the old preview away. */
     if(denied)return {body:{status:'denied',code:'watch_unavailable',offer:countered()}};
     const agreed=countered({id:AGREED,revision:2,state:'accepted',order_id:ORDER,quote:quote(PREVIEW,480000),counter_minor:null,counter_expires_at:null,agreed_counter:true});
     rows=[agreed,countered({revision:3,state:'closed'})];return {body:{status:'succeeded',offer:agreed}};
    }
   }
   return {status:503,body:{error:{code:'unavailable',request_id:'finding-test'}}};
  };
  const reply=answer();
  await route.fulfill({status:reply.status??200,contentType:'application/json',body:JSON.stringify(reply.body)});
 });
 return sent;
}
const fits=async(page:Page)=>expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'nothing runs off the side').toBe(true);

/* The page scrolls inside its own frame, so each picture uses a viewport tall enough to hold it. */
const SIZES=[['1440',{width:1440,height:1700}],['390',{width:390,height:2600}]] as const;
async function picture(page:Page,info:TestInfo,name:string,ready:Locator){
 await expect(ready).toBeVisible();
 await fits(page);
 const path=info.outputPath(`${name}.png`);
 await page.screenshot({path,animations:'disabled'});
 await info.attach(name,{path,contentType:'image/png'});
}

for(const locale of ['en','ar'] as const){
 const accepted=ACCEPTED[locale];
 for(const [size,viewport] of SIZES){
  test(`offers pictures for a guest in ${locale} at ${size}`,async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,'light');
   await page.setViewportSize(viewport);
   await serve(page,null);
   await openAtRest(page,`/${locale}/offers`);
   await picture(page,test.info(),`offers-guest-${locale}-${size}`,page.locator('[data-offer-terms]').getByRole('heading',{name:accepted.how}));
  });
  test(`offers pictures for a seller in ${locale} at ${size}`,async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,'light');
   await page.setViewportSize(viewport);
   await serve(page,'seller');
   await openAtRest(page,`/${locale}/offers`);
   const card=page.locator(`article[data-offer-id="${OFFER}"]`);
   await card.getByRole('button',{name:accepted.counterStart}).click();
   await page.getByRole('button',{name:accepted.minOpen}).click();
   const watch=page.locator(`[data-minimum-listing="${LISTING}"]`);
   await watch.getByRole('button',{name:accepted.minEdit}).click();
   await expect(watch.getByText(accepted.minUnset)).toBeVisible();
   await picture(page,test.info(),`offers-seller-${locale}-${size}`,card.getByRole('textbox',{name:accepted.counterAmount}));
  });
  test(`offers pictures for a buyer with a counter price in ${locale} at ${size}`,async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,'light');
   await page.setViewportSize(viewport);
   await serve(page,'buyer');
   await openAtRest(page,`/${locale}/offers`);
   const card=page.locator(`article[data-offer-id="${OFFER}"]`);
   await card.getByRole('button',{name:accepted.fees}).click();
   await picture(page,test.info(),`offers-buyer-${locale}-${size}`,card.getByRole('button',{name:accepted.accept}));
  });
 }
}

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en,account=locale==='ar'?accountAr:accountEn,accepted=ACCEPTED[locale];
 test(`a guest reads the offer terms before signing in in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,null);
  await page.goto(`/${locale}/offers`);
  const terms=page.locator('[data-offer-terms]');
  await expect(terms.getByRole('heading',{name:accepted.how})).toBeVisible();
  await expect(terms.getByRole('term')).toHaveCount(6);
  await expect(terms,'the terms say when a buyer must wait').toContainText(locale==='ar'?'إذا رُفضت ثلاثة من عروضك على ساعة واحدة خلال يومين':'Three of your offers on one watch declined within two days');
  const wall=page.getByRole('region',{name:account.wallTitle});
  await expect(wall).toBeVisible();
  expect((await terms.boundingBox())!.y,'the terms come before the sign-in panel').toBeLessThan((await wall.boundingBox())!.y);
  await fits(page);
 });

 test(`a seller sends one higher counter price in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const sent=await serve(page,'seller'),sends=`POST ${api}/pricing/v1/offers/${OFFER}/counter`;
  await page.goto(`/${locale}/offers`);
  const card=page.locator(`article[data-offer-id="${OFFER}"]`);
  await card.getByRole('button',{name:accepted.counterStart}).click();
  const amount=card.getByRole('textbox',{name:accepted.counterAmount});
  await amount.fill('4000');
  await card.getByRole('button',{name:accepted.counterSend}).click();
  await expect(card.getByText(accepted.tooLow),'a lower price is caught in place').toBeVisible();
  await expect(amount).toBeFocused();
  expect(sent.some(read=>read.key===sends),'nothing is sent for a lower price').toBe(false);

  await amount.fill('4800');
  await card.getByRole('button',{name:accepted.counterSend}).click();
  await expect(card.getByText(accepted.sent,{exact:true})).toBeVisible();
  await expect(card.getByRole('button',{name:t.acceptOffer}),'the first price can no longer be accepted').toHaveCount(0);
  await expect(card.getByRole('button',{name:accepted.counterStart}),'one counter price only').toHaveCount(0);
  expect(sent.find(read=>read.key===sends)?.body).toEqual({expected_revision:1,amount_minor:480000});
  await fits(page);
 });

 test(`a lost counter price keeps its Try again while the list cannot be read in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,'seller');
  const keys:(string|undefined)[]=[],sends:{search:string;body:string|null}[]=[];
  let down=false;
  /* The line drops with the first send: that answer and the list reads after it are lost. */
  await page.route(/\/pricing\/v1\/offers(\/|\?|$)/,async route=>{
   const request=route.request(),path=new URL(request.url()).pathname,lost={status:503,contentType:'application/json',body:JSON.stringify({error:{code:'unavailable',request_id:'finding-test'}})};
   if(request.method()==='POST'&&path===`${api}/pricing/v1/offers/${OFFER}/counter`){
    keys.push(request.headers()['idempotency-key']);
    sends.push({search:new URL(request.url()).search,body:request.postData()});
    down=keys.length===1;
    if(down)return route.fulfill(lost);
   }
   if(down&&request.method()==='GET'&&path===`${api}/pricing/v1/offers`)return route.fulfill(lost);
   return route.fallback();
  });
  await page.goto(`/${locale}/offers`);
  const card=page.locator(`article[data-offer-id="${OFFER}"]`);
  await card.getByRole('button',{name:accepted.counterStart}).click();
  await card.getByRole('textbox',{name:accepted.counterAmount}).fill('4800');
  await card.getByRole('button',{name:accepted.counterSend}).click();
  await expect(page.getByText(t.unavailableTitle,{exact:true}),'the list could not be read again').toBeVisible({timeout:20_000});
  await card.getByRole('button',{name:t.retry,exact:true}).click();
  await expect(card.getByText(accepted.sent,{exact:true})).toBeVisible();
  expect(keys.length).toBe(2);
  expect(keys[0],'a counter price carries its key').toMatch(OPERATION_KEY);
  expect(keys[1],'repeated as the same operation').toBe(keys[0]);
  expect(sends[1],'with the same price, for the same seller').toEqual(sends[0]);
 });

 test(`a lost answer that landed leaves nothing to repeat in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,'seller');
  let rejected=false;
  /* The rejection is saved, and only its answer is lost. */
  await page.route(/\/pricing\/v1\/offers(\/|\?|$)/,async route=>{
   const request=route.request(),path=new URL(request.url()).pathname;
   if(request.method()==='POST'&&path===`${api}/pricing/v1/offers/${OFFER}/answer`){
    rejected=true;
    return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:{code:'unavailable',request_id:'finding-test'}})});
   }
   if(rejected&&request.method()==='GET'&&path===`${api}/pricing/v1/offers`)return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({items:[offer({state:'rejected',revision:2})]})});
   return route.fallback();
  });
  await page.goto(`/${locale}/offers`);
  const card=page.locator(`article[data-offer-id="${OFFER}"]`);
  await card.getByRole('button',{name:t.rejectOffer,exact:true}).click();
  await expect(card.getByText(t.rejected,{exact:true}),'the row shows what happened').toBeVisible();
  await expect(page.getByText(t.unconfirmedTitle,{exact:true})).toHaveCount(0);
  await expect(page.getByRole('button',{name:t.retry,exact:true})).toHaveCount(0);
 });

 test(`a seller keeps a private minimum for one watch in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const sent=await serve(page,'seller');
  await page.goto(`/${locale}/offers`);
  await page.getByRole('button',{name:accepted.minOpen}).click();
  const watch=page.locator(`[data-minimum-listing="${LISTING}"]`);
  await watch.getByRole('button',{name:accepted.minEdit}).click();
  await expect(watch.getByText(accepted.minUnset)).toBeVisible();
  await watch.getByRole('textbox',{name:accepted.minAmount}).fill('4600');
  await watch.getByRole('button',{name:accepted.minSave}).click();
  await expect(watch.getByText(accepted.minSaved)).toBeVisible();
  await expect(watch.getByText(accepted.minCurrent)).toBeVisible();
  expect(sent.find(read=>read.key===`PUT ${api}/pricing/v1/offers/minimum/${LISTING}`)?.body).toEqual({listing_revision:3,minimum_minor:460000});
  await fits(page);
 });

 test(`blocking again after unblocking is a new decision in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const sent=await serve(page,'seller');
  const keys=(kind:string)=>sent.filter(read=>read.key===`POST ${api}/pricing/v1/offers/${OFFER}/${kind}`).map(read=>read.operation);
  await page.goto(`/${locale}/offers`);
  const card=page.locator(`article[data-offer-id="${OFFER}"]`),block=card.getByRole('button',{name:t.block,exact:true});
  await block.click();
  await page.getByRole('button',{name:t.retry,exact:true}).click();
  await expect.poll(()=>keys('block').length).toBe(2);
  await card.getByRole('button',{name:t.unblock,exact:true}).click();
  await expect.poll(()=>keys('unblock').length).toBe(1);
  await block.click();
  await expect.poll(()=>keys('block').length).toBe(3);
  const [lost,repeated,again]=keys('block');
  for(const key of [lost,repeated,again])expect(key,'every click carries its key').toMatch(OPERATION_KEY);
  expect(repeated,'a lost answer is repeated as the same operation').toBe(lost);
  expect(again,'a later click is a new operation').not.toBe(repeated);
 });

 test(`a refused counter acceptance asks for the fees again in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,'buyer',true);
  await page.goto(`/${locale}/offers`);
  const card=page.locator(`article[data-offer-id="${OFFER}"]`);
  await card.getByRole('button',{name:accepted.fees}).click();
  await card.getByRole('button',{name:accepted.accept}).click();
  await expect(card.getByRole('button',{name:accepted.fees}),'the old preview is gone').toBeEnabled();
  await expect(card.getByRole('button',{name:accepted.accept})).toHaveCount(0);
  await expect(card.getByText(t.conflictTitle,{exact:true}),'the refusal is explained').toBeVisible();
  await expect(card.getByRole('button',{name:t.retry}),'a refused answer is not repeated').toHaveCount(0);
 });

 test(`a denied counter acceptance drops the old fee preview in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,'buyer',false,true);
  await page.goto(`/${locale}/offers`);
  const card=page.locator(`article[data-offer-id="${OFFER}"]`);
  await card.getByRole('button',{name:accepted.fees}).click();
  await card.getByRole('button',{name:accepted.accept}).click();
  await expect(card.getByRole('button',{name:accepted.fees}),'the old preview is gone').toBeEnabled();
  await expect(card.getByRole('button',{name:accepted.accept})).toHaveCount(0);
 });

 test(`a buyer sees the fees on a counter price and then accepts it in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const sent=await serve(page,'buyer'),accepts=`POST ${api}/pricing/v1/offers/${OFFER}/counter/accept`;
  await page.goto(`/${locale}/offers`);
  const card=page.locator(`article[data-offer-id="${OFFER}"]`);
  await expect(card.getByText(accepted.answer,{exact:true})).toBeVisible();
  await expect(card.getByRole('button',{name:accepted.accept}),'no acceptance before the fees').toHaveCount(0);
  await expect(card.getByRole('button',{name:accepted.decline})).toBeEnabled();
  await expect(card.getByText(accepted.answerBy,{exact:true})).toBeVisible();
  await card.getByRole('button',{name:accepted.fees}).click();
  await expect(card.getByRole('button',{name:accepted.accept})).toBeVisible();
  await expect(card.getByText(accepted.fee,{exact:true}),'the buyer fee on the counter price').toBeVisible();
  await expect(card.locator('.l14-total dd').last(),'the exact total on the counter price, below the first price').toHaveText(accepted.payable);
  await expect(card.getByText(t.commission),'the buyer never sees the seller commission').toHaveCount(0);
  expect(sent.some(read=>read.key===accepts),'the preview alone agrees to nothing').toBe(false);
  await card.getByRole('button',{name:accepted.accept}).click();
  const done=page.locator(`article[data-offer-id="${AGREED}"]`);
  await expect(done.getByRole('link',{name:t.openOrder})).toBeVisible();
  await expect(done.getByText(accepted.badgeAgreed,{exact:true}),'the card says the price was agreed').toBeVisible();
  expect(sent.find(read=>read.key===`POST ${api}/pricing/v1/quotes`)?.body).toMatchObject({subject_id:LISTING,purpose:'offer',price_minor:480000});
  const order=sent.map(read=>read.key),review=order.indexOf(`POST ${api}/pricing/v1/quotes/${PREVIEW}/review`);
  expect(review,'the preview is marked reviewed').toBeGreaterThan(-1);
  expect(sent[review].body,'for exactly the fees that were shown').toEqual({subject_id:LISTING,subject_revision:3,purpose:'offer',currency:'USD',price_minor:480000,schedule_id:'usd-v2',source:'sample',quote_revision:1,payable_minor:494400});
  expect(review,'and only then accepted').toBeLessThan(order.indexOf(accepts));
  expect(sent.find(read=>read.key===accepts)?.body).toEqual({expected_revision:2,fee_quote_id:PREVIEW});
  await fits(page);
 });
}
