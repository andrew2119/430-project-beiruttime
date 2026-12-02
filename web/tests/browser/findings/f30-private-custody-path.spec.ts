import {expect,test,type Page} from '@playwright/test';
import {serveOperations,OPERATOR} from '../fixtures/operations';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import {shot} from '../visual/shot';

/**
 * F30, F32: a private sale moves seller, assigned expert, buyer. The expert signs
 * for the watch and later hands it on from their inspections page, and the buyer
 * confirms receipt on their delivery page. Each person sees only their own step.
 */

const COPY={
 en:{receive:'Sign the custody receipt',receiptTitle:'Record the watch you received from the seller',handTitle:'Record the handover to the buyer',buyerTitle:'Confirm what you received',
  watch:'Watch (brand, model, reference)',condition:'Condition',place:'Place',confirm:'Confirm receipt',hand:'Save handover to buyer',
  signed:'Custody receipt signed. You can open the inspection now.',handed:'Handover to the buyer recorded. The buyer confirms receipt next.',
  open:'Open inspection',back:'Back to your watches',expertFirst:'This watch goes to an assigned expert first, who checks it before it reaches the buyer.',
  received:'Received',sentToBuyer:'Handed over, not yet confirmed'},
 ar:{receive:'توقيع إيصال الحيازة',receiptTitle:'سجّل الساعة التي استلمتها من البائع',handTitle:'سجّل التسليم إلى المشتري',buyerTitle:'أكّد ما استلمته',
  watch:'الساعة (الماركة والطراز والمرجع)',condition:'الحالة',place:'المكان',confirm:'تأكيد الاستلام',hand:'حفظ التسليم إلى المشتري',
  signed:'تم توقيع إيصال الحيازة. يمكنك فتح الفحص الآن.',handed:'سُجّل التسليم إلى المشتري. يؤكد المشتري الاستلام بعد ذلك.',
  open:'فتح الفحص',back:'العودة إلى ساعاتك',expertFirst:'تذهب هذه الساعة أولًا إلى خبير مكلّف يفحصها قبل أن تصل إلى المشتري.',
  received:'تم الاستلام',sentToBuyer:'سُلّمت ولم يتأكد الاستلام بعد'},
} as const;

const api='/api/web/v1';
const id=(index:number)=>`00000030-2a4d-4e6f-8a9b-${String(index).padStart(12,'0')}`;
const SUBJECT=id(1),ORDER=id(21),LISTING=id(91);
const EXPERT={...OPERATOR,principal:{...OPERATOR.principal,permissions:['private-inspection.perform']}};
const BUYER_ID=id(5);
const BUYER={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER_ID,email:'person@example.test',display_name:'Test Person'},
 principal:{actor:{subject_id:BUYER_ID,session_id:'session-buyer',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-buyer'};
const order=(state:string,action:string|null,more:Record<string,unknown>={})=>({order_id:ORDER,listing_id:LISTING,order_revision:4,state,problem:null,received_at:null,closes_at:null,
 paid:true,private:true,action,hold:null,assignment_id:null,...more});
const fits=(page:Page)=>page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth);

/** The expert's own inspections and the order's custody, as they change with each record. */
async function serveExpert(page:Page){
 const seen={receipts:[] as Record<string,unknown>[],handovers:[] as Record<string,unknown>[]};
 let custody:'awaiting_handover'|'with_expert'|'handed_to_buyer'='awaiting_handover';
 await serveOperations(page,EXPERT);
 await page.route('**/api/web/v1/trust/v1/private-inspections/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname.split('/private-inspections/')[1];
  const answer=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  const inHand=custody!=='awaiting_handover';
  if(path==='assigned')return answer({schema_version:'private-inspection.v1',next_offset:null,items:[{subject_id:SUBJECT,order_id:ORDER,watch_id:id(41),listing_id:LISTING,
   watch_title:'Sample dive watch',custody_state:inHand?'with_expert':'awaiting_handover',assigned_at:'2026-11-29T09:00:00Z',state:inHand?'passed':null,revision:inHand?1:0,evidence_count:inHand?1:0}]});
  if(path===`${SUBJECT}/workspace`)return answer({schema_version:'private-inspection.v1',subject_id:SUBJECT,watch_id:id(41),watch_revision:1,actor_id:EXPERT.principal.actor.subject_id,
   organization_id:null,assignment_revision:1,quote_id:id(60),quote_revision:1,policy_revision:1,source_revision:1,expected_revision:1,custody_receipt_id:id(61),checklist_revision:1,
   evidence_refs:[id(70)],current_state:'passed'});
  if(path===`${SUBJECT}/current`)return answer({operation_id:id(80),state:'passed',revision:1,recorded_at:'2026-11-29T10:00:00Z',buyer_handover_blocked:false,seller_payout_blocked:false,
   seller_charge_required:false,buyer_watch_price_refund_ready:false,refundable_watch_price_minor:0,charge_amount_minor:0,currency:'USD',return_blocked:true,next_review_at:null,pending_reason:null});
  return answer({error:{code:'unavailable',request_id:'custody-test'}},503);
 });
 await page.route(`**${api}/orders/v1/order-handovers/${ORDER}**`,async route=>{
  const request=route.request(),path=new URL(request.url()).pathname;
  const answer=(body:unknown)=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(body)});
  if(request.method()==='POST'&&path.endsWith('/expert-receipts')){seen.receipts.push(request.postDataJSON());custody='with_expert';return answer({status:'succeeded',state:'with_expert'});}
  if(request.method()==='POST'&&path.endsWith('/expert-handovers')){seen.handovers.push(request.postDataJSON());custody='handed_to_buyer';return answer({status:'succeeded',state:'handed_to_buyer'});}
  if(request.method()==='GET')return answer(order(custody,custody==='awaiting_handover'?'expert_receipt':custody==='with_expert'?'expert_handover':null,{assignment_id:SUBJECT}));
  return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:{code:'unavailable',request_id:'custody-test'}})});
 });
 return seen;
}

async function fill(page:Page,copy:typeof COPY['en']|typeof COPY['ar']){
 const main=page.locator('main');
 await main.getByRole('textbox',{name:copy.watch,exact:true}).fill('Sample dive watch, serial checked');
 await main.getByRole('textbox',{name:copy.condition,exact:true}).fill('As listed');
 await main.getByRole('textbox',{name:copy.place,exact:true}).fill('Beirut');
}

for(const width of [1440,390] as const)for(const {locale,theme} of PREFERENCES){
 const copy=COPY[locale],name=(part:string)=>`${part}-${width}-${locale}-${theme}`;
 test.describe(`${width} ${locale} ${theme}`,()=>{
  test.use({viewport:{width,height:width===390?844:900}});

  test('the assigned expert signs for the watch, then hands it to the buyer after a pass',async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   const seen=await serveExpert(page);
   await page.goto(`/${locale}/operations/inspections`);
   const main=page.locator('main'),card=main.locator('article');
   await expect(card).toHaveCount(1);
   await expect(main.getByRole('button',{name:copy.open}),'nothing to inspect before the receipt').toHaveCount(0);
   await card.getByRole('button',{name:copy.receive}).click();

   await expect(main.getByRole('heading',{level:2,name:copy.receiptTitle})).toBeVisible();
   await fill(page,copy);
   expect(await fits(page)).toBe(true);
   await shot(page,name('expert-receipt'),{fullPage:true});
   await main.getByRole('button',{name:copy.confirm}).click();
   await expect(main.getByText(copy.signed)).toBeVisible();
   expect(seen.receipts).toHaveLength(1);
   expect(seen.receipts[0]).toMatchObject({assignment_id:SUBJECT,matches:'yes',expected_revision:4,actual_watch:'Sample dive watch, serial checked',location:'Beirut'});

   await main.getByRole('button',{name:copy.back}).click();
   await card.getByRole('button',{name:copy.open}).click();
   await expect(main.getByRole('heading',{level:2,name:copy.handTitle})).toBeVisible();
   await fill(page,copy);
   expect(await fits(page)).toBe(true);
   await shot(page,name('expert-handover'),{fullPage:true});
   await main.getByRole('button',{name:copy.hand}).click();
   await expect(main.getByText(copy.handed)).toBeVisible();
   expect(seen.handovers).toHaveLength(1);
   expect(seen.handovers[0]).toMatchObject({assignment_id:SUBJECT,expected_revision:4,location:'Beirut'});
   expect(seen.handovers[0],'a handover says nothing about matching').not.toHaveProperty('matches');
   await expect(main.getByRole('button',{name:copy.hand})).toHaveCount(0);
  });

  test('the buyer confirms the watch the expert handed over',async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   const sent:Record<string,unknown>[]=[];
   let received=false;
   await page.route('**/api/**',async route=>{
    const request=route.request(),path=new URL(request.url()).pathname,method=request.method();
    const answer=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
    if(method==='POST'&&path===`${api}/identity/v1/accounts/refresh`)return answer(BUYER);
    if(method==='GET'&&path===`${api}/orders/v1/order-handovers/${ORDER}`)return answer(received?order('received',null,{received_at:'2026-11-30T09:00:00Z',closes_at:'2026-12-03T09:00:00Z'}):order('handed_to_buyer','receipt'));
    if(method==='POST'&&path===`${api}/orders/v1/order-handovers/${ORDER}/buyer-receipts`){sent.push(request.postDataJSON());received=true;return answer({status:'succeeded',state:'received'});}
    if(method==='GET'&&path===`${api}/catalog/v1/discovery/watches/${LISTING}`)return answer({id:LISTING,revision:1,title:'Sample dive watch',brand:'Sample',model:'dive watch',location:'Beirut',price:{amount:'4200.00',currency:'USD'},photos:[]});
    return answer({error:{code:'unavailable',request_id:'custody-test'}},503);
   });
   await page.goto(`/${locale}/deliveries/${ORDER}`);
   const main=page.locator('main');
   await expect(main.getByRole('heading',{level:2,name:copy.sentToBuyer})).toBeVisible();
   await expect(main.getByText(copy.expertFirst),'the expert step is behind this buyer').toHaveCount(0);
   await expect(main.getByRole('heading',{level:2,name:copy.buyerTitle})).toBeVisible();
   await fill(page,copy);
   expect(await fits(page)).toBe(true);
   await shot(page,name('private-buyer-receipt'),{fullPage:true});
   await main.getByRole('button',{name:copy.confirm}).click();
   await expect(main.getByRole('heading',{level:2,name:copy.received})).toBeVisible();
   expect(sent).toHaveLength(1);
   expect(sent[0]).toMatchObject({matches:'yes',expected_revision:4});
   expect(sent[0],'the buyer sends no assignment').not.toHaveProperty('assignment_id');
  });
 });
}
