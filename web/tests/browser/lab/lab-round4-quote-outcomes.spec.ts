import {expect,test,type Page} from '@playwright/test';
import {tourSteps} from '../../../features/lab/tour';
import en from '../../../features/pricing/quote-en.json';
import ar from '../../../features/pricing/quote-ar.json';

/*
 * Lab round 4, steps 30 and 31 as the walk lived them.
 * Step 31: after the buyer presses Accept the card must say so where they pressed, from the reply,
 * before the list is read again and even if that read is stale, and the word Accepted must still be
 * on the page once the re-read has replaced the card. While the save is out the card says Saving.
 * Step 30: a quote sent for the first time is "Quote saved." with no word about an earlier acceptance;
 * that sentence is kept for a send that comes back already accepted.
 * English and Arabic, at 1440 and 390.
 */

const api='/api/web/v1';
const BUYER='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d',SHOP='8192a3b4-c5d6-4e7f-8091-a2b3c4d5e6f7';
const QUOTE='a3b4c5d6-e7f8-4091-a2b3-c4d5e6f70819',SOURCE='b4c5d6e7-f809-41a2-b3c4-d5e6f708192a',ASSESSMENT='c5d6e7f8-091a-42b3-84d5-e6f708192a3b',LINE='d6e7f809-1a2b-43c4-95e6-f708192a3b4c';
const LABOR_LINE='e6f70819-2a3b-4c4d-8e5f-6a7b8c9d0e1f';
const copy={en,ar} as const;
// The sentences this round adds, written out here so a changed catalog cannot move the expectation.
const confirm={en:'Accepted. Your acceptance of these exact lines and terms is saved.',ar:'مقبول. حُفظ قبولك لهذه البنود والشروط بدقتها.'} as const;
// The word the step 31 Lab line says you will see.
const BADGE={en:'Accepted',ar:'مقبول'} as const;
const SAVED={en:'Quote saved.',ar:'حُفظ عرض السعر.'} as const;
const EARLIER={en:'An earlier acceptance',ar:'القبول السابق'} as const;

const session=(organizations:string[])=>({access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'person@example.test',display_name:'Test Person'},
 principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations,organization_grants:organizations.map(organization_id=>({organization_id,roles:[],permissions:['business.jobs.write']}))},access_fingerprint:'fingerprint-1'});
const amounts={parts_minor:15000,labor_minor:0,assessment_fee_minor:0,platform_fee_minor:0,seller_commission_minor:0,seller_net_minor:15000,payable_minor:15000};
const quote=(state:'issued'|'accepted',revision=1)=>({id:QUOTE,revision,kind:'brand',source_id:SOURCE,source_revision:1,assessment_id:ASSESSMENT,assessment_revision:1,buyer_id:BUYER,organization_id:SHOP,author_id:SHOP,
 diagnosis:'The crystal is cracked.',warranty_terms:'Six months on the fitted part.',modification_terms:'No other part is changed.',indicative_basis:'Based on the bench check.',
 currency:'USD',lines:[{id:LINE,label:'Crystal',kind:'part',mandatory:true,part_reference:null,amount_minor:15000}],assessment_fee_minor:0,return_fee_minor:0,indicative_min_minor:10000,indicative_max_minor:20000,lead_time_days:14,
 expires_at:'2026-12-05T10:00:00Z',economics_expires_at:null,terms_digest:'digest',policy:{sample:true,schedule_id:'usd-job-v2',revision:2,buyer_fee_bps:0,business_fee_bps:0,seller_commission_bps:0,rounding:'half_up',minor_unit_exponent:2},
 full_total:amounts,state,decision:state==='accepted'?{state:'accepted',actor_id:BUYER,accepted_at:'2026-12-02T09:00:00Z',selected_line_ids:[LINE],amounts,terms_digest:'digest',accepted_fee_lines:{}}:undefined});
const list=(state:'issued'|'accepted',revision=1)=>({items:[quote(state,revision)],unavailable:[],total:1,page:1,page_size:10});
const unavailable={error:{code:'unavailable',request_id:'lab-round4'}};

/** The reads the page makes; the accept answer waits on `release` and the re-read answers `after`. */
async function serveBuyer(page:Page,after:'issued'|'accepted',reread=1){
 let release=()=>{};const gate=new Promise<void>(resolve=>{release=resolve;});
 let accepted=false;
 await page.clock.setFixedTime(new Date('2026-12-02T10:00:00Z'));
 await page.route('**/api/**',async route=>{
  const request=route.request(),key=`${request.method()} ${new URL(request.url()).pathname}`;
  const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(key===`POST ${api}/identity/v1/accounts/refresh`)return json(session([]));
  if(key===`GET ${api}/pricing/v1/brand-quotes`)return json(list(accepted?after:'issued',accepted?reread:1));
  if(key===`POST ${api}/pricing/v1/brand-quotes/${QUOTE}/accept`){await gate;accepted=true;return json({quote:quote('accepted')});}
  return json(unavailable,503);
 });
 await page.addInitScript(()=>localStorage.setItem('bt-lab-progress',JSON.stringify({done:[],hidden:true})));
 return release;
}

for(const locale of ['en','ar'] as const)for(const [width,height] of [[1440,900],[390,844]] as const){
 const t=copy[locale];
 for(const after of ['issued','accepted'] as const){
  test(`step 31: Accept says Saving where it was pressed, then Accepted from the reply, even if the re-read is ${after==='issued'?'stale':'fresh'}, in ${locale} at ${width}`,async({page},info)=>{
   await page.setViewportSize({width,height});
   const release=await serveBuyer(page,after);
   await page.goto(`/${locale}/brand-quotes`);
   const card=page.locator('.bt-card').filter({hasText:'The crystal is cracked.'}).first();
   await expect(card).toBeVisible({timeout:20_000});
   await card.getByRole('checkbox',{name:t.termsConsent,exact:true}).check();
   await card.getByRole('button',{name:t.accept,exact:true}).click();
   // While the save is out the card itself says so, where the buttons were.
   await expect(card.getByText(t.working,{exact:true}),'the card says Saving where the buyer pressed').toBeVisible();
   release();
   // The reply says accepted: the page says Accepted, in words, near the card the buyer pressed.
   const done=page.locator('.l14-grid').getByText(confirm[locale],{exact:true});
   await expect(done,'Accepted is said once the save returns').toBeVisible();
   // The word the Lab line quotes, whole, inside the status line itself.
   const said=(await done.textContent())??'';
   expect(said,'the status line holds the Lab line\'s own word, whole').toMatch(new RegExp(`(^|[^\\p{L}])${BADGE[locale]}([^\\p{L}]|$)`,'u'));
   // And it is still there after the re-read has landed, whether that read is stale or fresh.
   await page.waitForTimeout(1500);
   await expect(done,'Accepted is still said after the re-read').toBeVisible();
   await expect(page.getByRole('button',{name:t.accept,exact:true}),'a decided quote offers no second Accept').toHaveCount(0);
   if(after==='accepted')await expect(page.locator('.bt-badge').filter({hasText:t.accepted}).first()).toBeVisible();
   await page.screenshot({path:info.outputPath(`lab-round4-step31-${after}-${locale}-${width}.png`),animations:'disabled'});
  });
 }

 test(`step 31: an accepted revision 1 then an issued revision 2 of the same quote still offers Accept, in ${locale} at ${width}`,async({page})=>{
  await page.setViewportSize({width,height});
  const release=await serveBuyer(page,'issued',2);
  await page.goto(`/${locale}/brand-quotes`);
  const card=page.locator('.bt-card').filter({hasText:'The crystal is cracked.'}).first();
  await expect(card).toBeVisible({timeout:20_000});
  await card.getByRole('checkbox',{name:t.termsConsent,exact:true}).check();
  await card.getByRole('button',{name:t.accept,exact:true}).click();
  release();
  // The re-read brings a new revision of the same quote, issued: a new card, not the accepted one.
  await expect(page.getByRole('checkbox',{name:t.termsConsent,exact:true}),'the new revision offers its tick boxes').toBeVisible({timeout:20_000});
  await expect(page.getByRole('button',{name:t.accept,exact:true}),'the new revision offers Accept').toBeVisible();
  await expect(page.locator('.l14-grid').getByText(confirm[locale],{exact:true}),'the new revision is not said to be accepted').toHaveCount(0);
 });

 for(const reply of ['issued','accepted'] as const){
  test(`step 30: a send that comes back ${reply} says ${reply==='issued'?'Quote saved. only':'the earlier acceptance still stands'}, in ${locale} at ${width}`,async({page})=>{
   await page.setViewportSize({width,height});
   await page.clock.setFixedTime(new Date('2026-12-02T10:00:00Z'));
   await page.route('**/api/**',async route=>{
    const request=route.request(),address=new URL(request.url()),key=`${request.method()} ${address.pathname}`;
    const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
    if(key===`POST ${api}/identity/v1/accounts/refresh`)return json(session([SHOP]));
    if(key===`GET ${api}/pricing/v1/brand-quotes/context`)return json({source_id:SOURCE,source_revision:1,assessment_id:ASSESSMENT,assessment_revision:1,currency:'USD',diagnosis:'The crystal is cracked.',lines:[{id:LABOR_LINE,label:'Workshop labor',kind:'labor',mandatory:true,part_reference:null,builtin_key:'workshop_labor'}],current_quote:null});
    if(key===`GET ${api}/pricing/v1/brand-quotes`)return json({items:[],unavailable:[],total:0,page:1,page_size:10});
    if(key===`GET ${api}/pricing/v1/brand-quotes/chosen-customers`)return json({items:[],total:0,page:1,page_size:10});
    if(key===`POST ${api}/pricing/v1/brand-quotes`)return json({quote:quote(reply)});
    return json(unavailable,503);
   });
   await page.addInitScript(()=>localStorage.setItem('bt-lab-progress',JSON.stringify({done:[],hidden:true})));
   await page.goto(`/${locale}/brand-quotes?organization_id=${SHOP}&source_id=${SOURCE}&source_revision=1&assessment_id=${ASSESSMENT}&assessment_revision=1`);
   // The service's own labour line shows in the page's language, and the step 30 line names it so.
   const labour={en:'Workshop labor',ar:'عمل الورشة'}[locale];
   await expect(page.locator('[name="quote-'+LABOR_LINE+'"]'),'the labour box is named in the page language').toBeVisible({timeout:20_000});
   await expect(page.getByLabel(labour,{exact:true}),'the labour box carries the page-language name').toBeVisible();
   if(locale==='ar')await expect(page.getByText('Workshop labor'),'no English box name on the Arabic page').toHaveCount(0);
   expect(tourSteps.find(step=>step.id==='staff-sends-brand-quote')!.line[locale],'the step 30 line names the box as the page does').toContain(labour);
   await page.locator('[name="quote-'+LABOR_LINE+'"]').fill('150.00');
   await page.locator('[name="quote-lead"]').fill('14');
   await page.locator('[name="quote-warranty"]').fill('Six months on the fitted part.');
   await page.locator('[name="quote-modifications"]').fill('No other part is changed.');
   await page.locator('[name="quote-basis"]').fill('Based on the bench check.');
   await page.getByRole('button',{name:t.issue,exact:true}).click();
   const status=page.getByRole('status').filter({hasText:SAVED[locale]});
   await expect(status,'the saved line shows').toBeVisible({timeout:20_000});
   if(reply==='issued')await expect(status,'a first send never speaks of an earlier acceptance').not.toContainText(EARLIER[locale]);
   else await expect(status,'a send that returns accepted keeps the earlier-acceptance line').toContainText(EARLIER[locale]);
  });
 }
}

// A labour line a person typed (no builtin_key) shows exactly as typed, even when its words match the built-in one.
test('step 30: a typed labour line keeps its own words in Arabic',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await page.clock.setFixedTime(new Date('2026-12-02T10:00:00Z'));
 await page.route('**/api/**',async route=>{
  const request=route.request(),key=`${request.method()} ${new URL(request.url()).pathname}`;
  const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(key===`POST ${api}/identity/v1/accounts/refresh`)return json(session([SHOP]));
  if(key===`GET ${api}/pricing/v1/brand-quotes/context`)return json({source_id:SOURCE,source_revision:1,assessment_id:ASSESSMENT,assessment_revision:1,currency:'USD',diagnosis:'The crystal is cracked.',lines:[{id:LINE,label:'Workshop labor',kind:'labor',mandatory:true,part_reference:null,builtin_key:null}],current_quote:null});
  if(key===`GET ${api}/pricing/v1/brand-quotes`)return json({items:[],unavailable:[],total:0,page:1,page_size:10});
  if(key===`GET ${api}/pricing/v1/brand-quotes/chosen-customers`)return json({items:[],total:0,page:1,page_size:10});
  return json(unavailable,503);
 });
 await page.addInitScript(()=>localStorage.setItem('bt-lab-progress',JSON.stringify({done:[],hidden:true})));
 await page.goto(`/ar/brand-quotes?organization_id=${SHOP}&source_id=${SOURCE}&source_revision=1&assessment_id=${ASSESSMENT}&assessment_revision=1`);
 await expect(page.locator('[name="quote-'+LINE+'"]')).toBeVisible({timeout:20_000});
 await expect(page.getByLabel('Workshop labor',{exact:true}),'a typed line is shown as typed').toBeVisible();
});
