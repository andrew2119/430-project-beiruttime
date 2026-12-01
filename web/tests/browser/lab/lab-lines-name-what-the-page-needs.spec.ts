import {expect,test,type Page} from '@playwright/test';
import {tourSteps} from '../../../features/lab/tour';
import quoteEn from '../../../features/pricing/quote-en.json';
import quoteAr from '../../../features/pricing/quote-ar.json';

/*
 * A person who follows a Lab line word for word must get the outcome it promises, so the line names
 * everything its page needs.
 * Step 27: two drafts can carry the Lab walk's label once an earlier walk has sent one; the list
 * says which is sent and which is not, and the line names the one to open.
 * Step 30: the send form needs a price for each line, both fees, the indicative range, the lead time
 * (14 days, from the recorded assessment) and three texts; the line names every one.
 * Step 31: a buyer who has a business sees Acting as above the quotes and must choose Personal.
 * In English and Arabic.
 */

const api='/api/web/v1';
const stepOf=(id:string)=>tourSteps.find(step=>step.id===id)!;
const BUYER='0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e',BRAND='6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c2d';
const SENT='5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d',FRESH='3e4f5a6b-7c8d-4e9f-8a0b-1c2d3e4f5a6b',REQUEST='4f1a2f5f-f8ed-41e2-b38d-b0896ce91513';
const LAB_DRAFT='Sample watch for the Lab walk';
const words={
 en:{resume:'Resume draft',consent:'Give private consent for this request',sent:'Sent',unsent:'Not sent yet',actingAs:'Acting as',personal:'Personal',send:'Send a quote',saved:'Quote saved'},
 ar:{resume:'استئناف المسودة',consent:'امنح موافقتك الخاصة لهذا الطلب',sent:'أُرسلت',unsent:'لم تُرسل بعد',actingAs:'التصرف باسم',personal:'شخصي',send:'إرسال عرض سعر',saved:'حُفظ عرض السعر'},
} as const;
const quoteWords={en:quoteEn,ar:quoteAr} as const;
const person=(id:string,organizations:string[],roles:string[])=>({access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id,email:'person@example.test',display_name:'Test Person'},principal:{actor:{subject_id:id,session_id:'session-1',organization_id:organizations[0]??null},roles,permissions:[],organizations,organization_grants:organizations.map(organization_id=>({organization_id,roles,permissions:[]}))},access_fingerprint:`fingerprint-${id}`});
const draft=(id:string,submitted:string|null)=>({id,revision:1,updated_at:'2026-12-01T09:00:00Z',status:'draft',approved:false,payment_authority:false,submitted_request_id:submitted,brand_id:BRAND,kind:'customization',watch_context:'owned_watch',watch_reference:LAB_DRAFT,scope_intent:'Engrave the caseback',notes:'',options:{}});
const section={status:'pending',reason:''};
const readiness=(d:ReturnType<typeof draft>)=>({draft:d,brand:{status:'available',data:{id:BRAND,name:'Sample Atelier',kind:'brand',sample_content:true,revision:1}},options:null,intake:null,sections:{quote:section,consent:section,work:section,quality:section,collection:section}});

async function serve(page:Page,answers:(key:string,url:URL,json:(body:unknown,status?:number)=>Promise<void>)=>Promise<boolean>|boolean,who:unknown){
 await page.route('**/api/**',async route=>{
  const request=route.request(),url=new URL(request.url()),key=`${request.method()} ${url.pathname}`;
  const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(key===`POST ${api}/identity/v1/accounts/refresh`)return json(who);
  if(await answers(key,url,json))return;
  return json({error:{code:'unavailable',request_id:'lab-lines'}},503);
 });
 await page.addInitScript(()=>localStorage.setItem('bt-lab-progress',JSON.stringify({done:[],hidden:true})));
}

for(const locale of ['en','ar'] as const){
 const t=words[locale];

 test(`step 27: the list tells the sent draft from the open one, the line names the open one, in ${locale}`,async({page})=>{
  const step=stepOf('buyer-sends-brand-request'),line=step.line[locale];
  expect(line,'the line says which draft to open').toContain(t.unsent);
  expect(line.indexOf(t.unsent),'it says so before consent').toBeLessThan(line.indexOf(t.consent));
  const sent=draft(SENT,REQUEST),fresh=draft(FRESH,null);
  await page.setViewportSize({width:1440,height:900});
  await serve(page,(key,_url,json)=>{
   if(key===`GET ${api}/catalog/v1/request-drafts`){void json({items:[sent,fresh],total:2,next_cursor:null});return true;}
   if(key===`GET ${api}/catalog/v1/request-drafts/${FRESH}`){void json(fresh);return true;}
   if(key===`GET ${api}/catalog/v1/request-drafts/${FRESH}/readiness`){void json(readiness(fresh));return true;}
   if(key===`GET ${api}/catalog/v1/request-drafts/${SENT}`){void json(sent);return true;}
   if(key===`GET ${api}/catalog/v1/request-drafts/${SENT}/readiness`){void json(readiness(sent));return true;}
   if(key===`GET ${api}/eligibility/v1/consents`){void json({consents:[]});return true;}
   return false;
  },person(BUYER,[],['buyer']));
  await page.goto(`/${locale}${step.path}`);
  const rows=page.getByRole('list',{name:t.resume,exact:true}).getByRole('listitem');
  await expect(rows,'both drafts are listed, none hidden').toHaveCount(2,{timeout:20_000});
  await expect(rows.filter({hasText:t.unsent}),'exactly one row says it is not sent yet').toHaveCount(1);
  await expect(rows.filter({hasText:t.unsent}).getByRole('button',{name:LAB_DRAFT,exact:true})).toBeVisible();
  await expect(rows.filter({hasNotText:t.unsent}).getByText(t.sent,{exact:true}),'the other row says it was sent').toBeVisible();
  await rows.filter({hasText:t.unsent}).getByRole('button',{name:LAB_DRAFT,exact:true}).click();
  await expect(page.getByRole('link',{name:t.consent,exact:true}),'the open draft shows consent').toBeVisible();
 });

 test(`step 30: the line names every box the send form needs and following it gets Quote saved, in ${locale}`,async({page})=>{
  const step=stepOf('staff-sends-brand-quote'),line=step.line[locale],q=quoteWords[locale];
  const ORG='2b1a0f9e-8d7c-4b6a-9f5e-4d3c2b1a0f9e',STAFF='6c1e4d2f-3b5a-4c7d-9e8f-1a2b3c4d5e6f';
  const context={source_id:REQUEST,source_revision:1,assessment_id:'20ac9e6b-670f-453f-bded-c4bf9a2518bf',assessment_revision:1,currency:'USD',diagnosis:'Sample assessment',lines:[{id:'labor',label:'Workshop labor',kind:'labor',mandatory:true,part_reference:null}]};
  let posted:Record<string,unknown>|null=null;
  await page.setViewportSize({width:1440,height:900});
  await serve(page,async(key,_url,json)=>{
   if(key===`GET ${api}/identity/v1/businesses/${ORG}`){await json({id:ORG,public_name:'Sample Atelier',kind:'brand',capabilities:['customization'],state:'active',revision:1,sample:true,platform_onboarded:true,authenticated_business:true,independent_watch_authentication_required:false});return true;}
   if(key===`GET ${api}/pricing/v1/brand-quotes/context`){await json(context);return true;}
   if(key===`GET ${api}/pricing/v1/brand-quotes`){await json({items:[],unavailable:[],total:0,page:1,page_size:10});return true;}
   if(key===`POST ${api}/pricing/v1/brand-quotes`){await json({id:'quote-1'});return true;}
   return false;
  },person(STAFF,[ORG],['brand']));
  page.on('request',request=>{if(request.method()==='POST'&&request.url().includes('/pricing/v1/brand-quotes'))posted=request.postDataJSON();});
  await page.goto(`/${locale}/brand-quotes?source_id=${REQUEST}&source_revision=1&assessment_id=${context.assessment_id}&assessment_revision=1&organization_id=${ORG}`);
  const form=page.locator('form.l14-form');
  await expect(form,'the send form is drawn').toBeVisible({timeout:20_000});
  // Every required box the form shows, except the per-line prices ("each price"), is named in the line.
  const required=await form.locator('[required]').evaluateAll(nodes=>nodes.map(node=>((node as HTMLInputElement).labels?.[0]?.textContent??'').trim()));
  const missing=required.filter(label=>label!==context.lines[0].label&&!line.includes(label));
  expect(missing,'required boxes the line does not name').toEqual([]);
  expect(line,'the lead time comes from the recorded assessment: 14 days').toContain('14');
  expect(line,'the line names the Acting as choice where a person may still have to make it').toContain(t.actingAs);
  // Do exactly what the line says.
  await form.getByLabel(context.lines[0].label,{exact:true}).fill('150');
  await form.getByLabel(q.days,{exact:true}).fill('14');
  await form.getByLabel(q.warranty,{exact:true}).fill('Twelve months on the work');
  await form.getByLabel(q.modifications,{exact:true}).fill('Engraving only, no case changes');
  await form.getByLabel(q.indicative,{exact:true}).fill('The agreed sample work');
  await form.getByRole('button',{name:words[locale].send,exact:true}).click();
  await expect(page.getByText(words[locale].saved),'Quote saved shows').toBeVisible({timeout:20_000});
  expect(posted,'the quote was sent').not.toBeNull();
  expect((posted as unknown as Record<string,unknown>).lead_time_days,'the lead time sent is 14').toBe(14);
 });

 test(`step 31: the line names the Acting as and Personal choice the page offers a buyer with a business, in ${locale}`,async()=>{
  const step=stepOf('buyer-accepts-brand-quote'),line=step.line[locale];
  expect(line,'the line names Acting as').toContain(t.actingAs);
  expect(line,'the line names Personal').toContain(t.personal);
  expect(line.indexOf(t.personal),'the choice comes before the terms are ticked').toBeLessThan(line.indexOf(quoteWords[locale].termsConsent.replace(/\.$/,'')));
  // The page's own words are the ones the line uses.
  expect(quoteWords[locale].scope,'the page calls the choice Acting as').toBe(t.actingAs);
  expect(quoteWords[locale].personal,'the page calls its personal choice Personal').toBe(t.personal);
 });
}

/*
 * Step 30 on a phone: the Send a quote link on the recorded assessment is followed inside the app,
 * not by typing the address, and it carries the assessing business. The quotes page must open on
 * that business with the send form, whatever the width, not on Personal with "Nothing here yet".
 */
for(const locale of ['en','ar'] as const)for(const [width,height] of [[1440,900],[390,844]] as const){
 test(`step 30: an in-app Send a quote link opens the send form on its business, in ${locale} at ${width}`,async({page})=>{
  const q=quoteWords[locale];
  const ORG='2b1a0f9e-8d7c-4b6a-9f5e-4d3c2b1a0f9e',STAFF='6c1e4d2f-3b5a-4c7d-9e8f-1a2b3c4d5e6f';
  const context={source_id:REQUEST,source_revision:1,assessment_id:'20ac9e6b-670f-453f-bded-c4bf9a2518bf',assessment_revision:1,currency:'USD',diagnosis:'Sample assessment',lines:[{id:'labor',label:'Workshop labor',kind:'labor',mandatory:true,part_reference:null}]};
  await page.setViewportSize({width,height});
  await serve(page,async(key,_url,json)=>{
   if(key===`GET ${api}/identity/v1/businesses/${ORG}`){await json({id:ORG,public_name:'Sample Atelier',kind:'brand',capabilities:['customization'],state:'active',revision:1,sample:true,platform_onboarded:true,authenticated_business:true,independent_watch_authentication_required:false});return true;}
   if(key===`GET ${api}/pricing/v1/brand-quotes/context`){await json(context);return true;}
   if(key===`GET ${api}/pricing/v1/brand-quotes`){await json({items:[],unavailable:[],total:0,page:1,page_size:10});return true;}
   return false;
  },person(STAFF,[ORG],['brand']));
  // Start on another page of the app, then follow a link the way the assessment's button does.
  await page.goto(`/${locale}/offers`);
  await expect(page.getByText(q.scope,{exact:true}).first(),'the app is up on another page').toBeVisible({timeout:20_000});
  const target=`/${locale}/brand-quotes?source_id=${REQUEST}&source_revision=1&assessment_id=${context.assessment_id}&assessment_revision=1&organization_id=${ORG}`;
  await page.evaluate(href=>{
   const router=(window as unknown as {next?:{router?:{push:(to:string)=>void}}}).next?.router;
   if(!router)throw new Error('the app router is not reachable');
   router.push(href);
  },target);
  await expect(page,'the link lands on the quotes page').toHaveURL(url=>url.pathname===`/${locale}/brand-quotes`);
  await expect(page.locator('form.l14-form'),'the send form is drawn for the business the link carries').toBeVisible({timeout:20_000});
  await expect(page.getByText(words[locale].send,{exact:true}).first()).toBeVisible();
 });
}
