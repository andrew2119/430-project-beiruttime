import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/*
 * A buyer withdrew consent for a customization, so the shop's job is on hold.
 * Every screen that shows that job says why in plain words, in both languages
 * and both themes, and none shows a raw code, a blank badge or an unknown
 * label. Every record here is sample data.
 */

const NOW=new Date('2026-12-01T10:00:00Z');
const api='/api/web/v1';
const PERSON='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const SHOP='8192a3b4-c5d6-4e7f-8091-a2b3c4d5e6f7';
const JOB='a3b4c5d6-e7f8-4091-a2b3-c4d5e6f70819';
const REQUEST='b4c5d6e7-f809-41a2-b3c4-d5e6f708192a';
const WATCH='c5d6e7f8-091a-42b3-84d5-e6f708192a3b';
const SINCE='2026-12-01T08:30:00Z';
const GRANTS=['business.jobs.write','business.records.read'];

/** The words each screen must show for this hold. */
const WORDS={
 en:{list:'Work is on hold because the buyer withdrew consent for this request.',
  refused:'Work on this job is on hold because the buyer withdrew consent for this request. Nothing was recorded.',
  label:'On hold: the buyer withdrew consent',
  buyer:'Work is on hold because you withdrew consent for this request. Nothing is cancelled or refunded. Send a new request and give consent again to go on.'},
 ar:{list:'العمل متوقف لأن المشتري سحب موافقته على هذا الطلب.',
  refused:'العمل على هذه المهمة متوقف لأن المشتري سحب موافقته على هذا الطلب. لم يُسجل أي شيء.',
  label:'متوقف: سحب المشتري موافقته',
  buyer:'العمل متوقف لأنك سحبت موافقتك على هذا الطلب. لم يُلغَ أو يُسترد أي شيء. أرسل طلباً جديداً وامنح موافقتك مرة أخرى للمتابعة.'},
} as const;
const RAW=/consent_withdrawn|work_held|workPaused|undefined|\[object/;

const session=(shop:boolean)=>({access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:PERSON,email:'person@example.test',display_name:'Test Person'},
 principal:{actor:{subject_id:PERSON,session_id:'session-1',organization_id:null},roles:shop?['dealer']:['buyer'],permissions:[],organizations:shop?[SHOP]:[],
 organization_grants:shop?[{organization_id:SHOP,roles:['dealer'],permissions:GRANTS}]:[]},access_fingerprint:'fingerprint-1'});
const held={id:JOB,watch_id:WATCH,order_kind:'customization_job',payment_state:'paid_held',custody:true,held:true,hold_kind:'consent_withdrawn',held_since:SINCE,created_at:'2026-11-30T06:14:00Z',request_id:REQUEST};

/** Signs the person in and answers the pages' own reads; anything else is an outage. */
async function serve(page:Page,shop:boolean){
 await page.clock.setFixedTime(NOW);
 const answers:Record<string,{status?:number;body:unknown}>={
  [`GET ${api}/identity/v1/businesses/${SHOP}`]:{body:{id:SHOP,public_name:'Sample Atelier'}},
  [`GET ${api}/service-operations/v1/directory/maintenance/${SHOP}/choices`]:{body:{items:[{id:REQUEST,purpose:'customization',revision:1,chosen_at:'2026-11-30T06:07:00Z'}],next_after:null}},
  [`GET ${api}/service-operations/v1/authorized-work/jobs`]:{body:{items:[held],next_cursor:null}},
  // A work step on this job is refused as paused.
  [`GET ${api}/service-operations/v1/authorized-work/subjects/${JOB}`]:{status:409,body:{error:{code:'paused',request_id:'finding-test',details:{}}}},
  [`GET ${api}/service-operations/v1/business-jobs`]:{body:{items:[{kind:'work',id:JOB,reference:'',status:'work_held_consent',date:'2026-11-30T06:14:00Z'}],next_cursor:null,kinds:['work']}},
  [`GET ${api}/orders/v1/orders`]:{body:{items:[{id:JOB,order_kind:'customization_job',state:'paid_held',total_minor:18000,hold_kind:'consent_withdrawn',held_since:SINCE}]}},
  [`GET ${api}/orders/v1/orders/${JOB}`]:{body:{order:{id:JOB,order_kind:'customization_job',state:'paid_held',total_minor:18000,hold_kind:'consent_withdrawn',held_since:SINCE},history:[{action:'allocate-job',occurred_at:'2026-11-30T06:14:00Z'},{action:'payment-confirmed',occurred_at:'2026-11-30T07:00:00Z'}]}},
  [`GET ${api}/service-operations/v1/authorized-work/mine/${JOB}`]:{body:{subject_id:JOB,paused:false,items:[]}},
 };
 await page.route('**/api/**',async route=>{
  const request=route.request(),url=new URL(request.url()),key=`${request.method()} ${url.pathname}`;
  const answer=key===`POST ${api}/identity/v1/accounts/refresh`?{body:session(shop)}:answers[key];
  await route.fulfill({status:answer?.status??(answer?200:503),contentType:'application/json',body:JSON.stringify(answer?.body??{error:{code:'unavailable',request_id:'finding-test'}})});
 });
}

for(const {locale,theme} of PREFERENCES){
 const words=WORDS[locale];
 test.describe(`consent hold, ${locale}, ${theme}`,()=>{
  test.beforeEach(async({context,baseURL})=>{await chooseTheme(context,baseURL!,theme);});

  test('the shop desk lists the held job with the consent reason',async({page})=>{
   await serve(page,true);
   await page.goto(`/${locale}/business/work?organization_id=${SHOP}`);
   const main=page.locator('main'),row=main.locator('li.bt-work-job');
   await expect(row).toHaveCount(1);
   await expect(row.getByText(words.list,{exact:true})).toBeVisible();
   await expect(row).not.toContainText(RAW);
  });

  test('the request that became the held job carries the consent reason',async({page})=>{
   await serve(page,true);
   await page.goto(`/${locale}/business/work?organization_id=${SHOP}`);
   const main=page.locator('main');
   // The job's own row and the request it came from both say why.
   await expect(main.getByText(words.list,{exact:true})).toHaveCount(2);
   await expect(main).not.toContainText(RAW);
  });

  test('a refused work step on the held job says why',async({page})=>{
   await serve(page,true);
   await page.goto(`/${locale}/business/work?organization_id=${SHOP}&job=${JOB}`);
   const main=page.locator('main');
   await expect(main.getByText(words.refused,{exact:true})).toBeVisible();
   await expect(main).not.toContainText(RAW);
  });

  test('the business jobs list labels the held job',async({page})=>{
   await serve(page,true);
   await page.goto(`/${locale}/services`);
   const item=page.locator('li.bt-job');
   await expect(item).toHaveCount(1);
   await expect(item.getByText(words.label)).toBeVisible();
   await expect(item).not.toContainText(RAW);
  });

  test('the buyer card names the withdrawn consent',async({page})=>{
   await serve(page,false);
   await page.goto(`/${locale}/care/jobs`);
   const main=page.locator('main');
   await expect(main.getByText(words.buyer,{exact:true})).toBeVisible();
   await expect(main).not.toContainText(RAW);
  });
 });
}
