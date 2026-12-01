import type { Page } from '@playwright/test';

/**
 * Made-up answers for the operations and business pages' own requests, for specs
 * that run without the local service stack. Anything not listed is an outage, so
 * a page can never read a neighbouring endpoint's answer by mistake.
 */

const api='/api/web/v1';
const directory=`${api}/identity/v2/businesses`;
const uuid=(group:number,index:number)=>`${String(group).padStart(8,'0')}-2a4d-4e6f-8a9b-${String(index).padStart(12,'0')}`;
const rows=<Row,>(count:number,row:(index:number)=>Row)=>Array.from({length:count},(_,index)=>row(index+1));

const person=(group:number,roles:string[])=>({access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:uuid(group,1),email:'person@example.test',display_name:'Test Person'},principal:{actor:{subject_id:uuid(group,1),session_id:`session-${group}`,organization_id:null},roles,permissions:[],organizations:[],organization_grants:[]},access_fingerprint:`fingerprint-${group}`});
export const OPERATOR=person(1,['operator']);
export const BUYER=person(2,['buyer']);

/** The operations pages in the order the sidebar and the tab row list them. */
export const OPERATIONS_PAGES=[
 {href:'/operations/dashboard',menu:{en:'Operations',ar:'العمليات'},tab:{en:'Desk',ar:'المكتب'}},
 {href:'/operations/verification',menu:{en:'Verification',ar:'التحقق'},tab:{en:'Verification',ar:'التحقق'}},
 {href:'/operations/moderation',menu:{en:'Trust & safety',ar:'الثقة والسلامة'},tab:{en:'Trust & safety',ar:'الثقة والسلامة'}},
 {href:'/operations/inspections',menu:{en:'Inspections',ar:'الفحوصات'},tab:{en:'Inspections',ar:'الفحوصات'}},
 {href:'/operations/auction-exceptions',menu:{en:'Auction exceptions',ar:'استثناءات المزاد'},tab:{en:'Auction exceptions',ar:'استثناءات المزاد'}},
 {href:'/operations/audit',menu:{en:'Audit',ar:'التدقيق'},tab:{en:'Audit',ar:'التدقيق'}},
 {href:'/operations/fraud-signals',menu:{en:'Fraud signals',ar:'إشارات الاحتيال'},tab:{en:'Fraud signals',ar:'إشارات الاحتيال'}},
 {href:'/operations/payouts',menu:{en:'Payouts',ar:'الدفعات'},tab:{en:'Payouts',ar:'الدفعات'}},
 {href:'/operations/brand-grants',menu:{en:'Brand approvals',ar:'موافقات العلامات التجارية'},tab:{en:'Brand approvals',ar:'موافقات العلامات التجارية'}},
] as const;

/** The one tab row operations pages share. */
export const operationsTabRow=(page:Page)=>page.locator('.bt-segmented').filter({has:page.locator('a[href$="/operations/audit"]')});

const paged=<Item,>(items:Item[],total=items.length)=>({items,page:1,page_size:25,total});
const queue=(id:string)=>({id,route:`/operations/dashboard/queues/${id}`,state:'ready',commands:false,items:rows(12,index=>({id:uuid(3,index),status:'pending',revision:index})),prerequisites:[]});

const answers:Record<string,unknown>={
 [directory]:paged(rows(8,index=>({id:uuid(4,index),public_name:`Test Dealer ${index}`,kind:'dealer',capabilities:['sales','servicing'],state:'active',revision:2,sample:false,platform_onboarded:true,authenticated_business:true,independent_watch_authentication_required:false})),30),
 [`${api}/identity/v1/listing-reviews`]:paged(rows(6,index=>({listing_id:uuid(5,index),watch_id:uuid(6,index),listing_revision:1,revision:1,seller_id:uuid(7,index),seller_name:'Test Seller',reviewer_id:null,reviewer_name:null,waiting_since:'2026-11-01T09:00:00Z'}))),
 [`${api}/catalog/v1/operator/possession-listings`]:{items:rows(6,index=>({id:uuid(5,index),revision:1,status:'submitted',watch_id:uuid(6,index),brand:'Test Brand',model:`Field ${index}`,reference:`TB-${index}`}))},
 [`${api}/identity/v2/private-reviews`]:paged([]),
 [`${api}/identity/v2/private-review-choices`]:{assigned:[],waiting:[],reviews:[],reviewers:[]},
 [`${api}/communications/v1/operator-workspace/queues`]:{queues:['verification','moderation','inspection','disputes','quality'].map(queue)},
 [`${api}/communications/v1/operator-workspace/queues/verification`]:queue('verification'),
 [`${api}/trust/v1/moderation/cases`]:{items:rows(8,index=>({id:uuid(8,index),target_kind:'listing',status:'open',revision:1,can_claim:true,assigned_to:null})),next_offset:null},
 [`${api}/orders/v1/releases/assigned`]:{items:[]},
};

/** Signs the given person in (none means a guest) and answers the pages' reads. */
export async function serveOperations(page:Page,who?:unknown){
 const refused=(status:number,code:string)=>({status,body:{error:{code,request_id:'support-test'}}});
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname,method=request.method();
  // The business directory is public; every other read needs a signed-in person.
  const answer=method==='POST'&&path===`${api}/identity/v1/accounts/refresh`?(who?{status:200,body:who}:refused(401,'unauthorized'))
   :method==='GET'&&path in answers&&(who||path===directory)?{status:200,body:answers[path]}
   :refused(503,'unavailable');
  await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
 });
}
