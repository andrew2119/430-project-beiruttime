import {expect,test,type Page} from '@playwright/test';
import {tourSteps} from '../../../features/lab/tour';

/*
 * The Lab guide never asks for a click its page does not offer.
 * Step 27 opens the buyer's custom requests, where consent lives on a saved draft, so its line
 * first names the Resume draft click and the Lab walk's own draft, in the page's words, and with
 * that one unsent draft listed, that click shows the consent link the line asks for next.
 * Step 31 opens Brand quotes, where a buyer with no business sees no Acting as choice, so its line
 * names the choice only as one to make if it shows.
 * In English and Arabic.
 */

const api='/api/web/v1';
const BUYER='0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e';
const BRAND='6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c2d';
const DRAFT='3e4f5a6b-7c8d-4e9f-8a0b-1c2d3e4f5a6b';
// The Lab walk's setup leaves the buyer exactly one unsent draft under this label (typed data, the
// same in both languages).
const LAB_DRAFT='Sample watch for the Lab walk';
// The page's own words, written out here so a changed catalog cannot move the expectation with it.
const words={
 en:{resume:'Resume draft',consent:'Give private consent for this request',actingAs:'Acting as',empty:'Nothing here yet'},
 ar:{resume:'استئناف المسودة',consent:'امنح موافقتك الخاصة لهذا الطلب',actingAs:'التصرف باسم',empty:'لا شيء هنا بعد'},
} as const;
const session={
 access_token:'test-token',token_type:'Bearer',expires_in:900,
 account:{id:BUYER,email:'buyer.demo@example.test',display_name:'Test Buyer'},
 principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},
 access_fingerprint:'fingerprint-1',
};
const draft={id:DRAFT,revision:1,updated_at:'2026-12-01T09:00:00Z',status:'draft',approved:false,payment_authority:false,submitted_request_id:null,brand_id:BRAND,kind:'customization',watch_context:'owned_watch',watch_reference:LAB_DRAFT,scope_intent:'Engrave the caseback',notes:'',options:{}};
const section={status:'pending',reason:''};
const readiness={draft,brand:{status:'available',data:{id:BRAND,name:'Sample Atelier',kind:'brand',sample_content:true,revision:1}},options:null,intake:null,sections:{quote:section,consent:section,work:section,quality:section,collection:section}};

/** The buyer, with no business, is signed in and has the Lab walk's one unsent draft; anything else is an outage. */
async function serve(page:Page){
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
  const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(key===`POST ${api}/identity/v1/accounts/refresh`)return json(session);
  if(key===`GET ${api}/catalog/v1/request-drafts`)return json({items:[draft],total:1,next_cursor:null});
  if(key===`GET ${api}/catalog/v1/request-drafts/${DRAFT}`)return json(draft);
  if(key===`GET ${api}/catalog/v1/request-drafts/${DRAFT}/readiness`)return json(readiness);
  if(key===`GET ${api}/eligibility/v1/consents`)return json({consents:[]});
  if(key===`GET ${api}/pricing/v1/brand-quotes`)return json({items:[],unavailable:[],total:0,page:1,page_size:10});
  return json({error:{code:'unavailable',request_id:'lab-step27'}},503);
 });
 // Where the Lab is drawn, its panel stays folded here: this check reads the page, not the panel.
 await page.addInitScript(()=>localStorage.setItem('bt-lab-progress',JSON.stringify({done:[],hidden:true})));
}

const stepOf=(id:string)=>tourSteps.find(step=>step.id===id)!;

for(const locale of ['en','ar'] as const){
 const t=words[locale];

 test(`step 27 names the Resume draft click and the Lab walk draft before consent, and that click shows consent, in ${locale}`,async({page},info)=>{
  const step=stepOf('buyer-sends-brand-request');
  expect(step.path,'the step opens the custom requests').toBe('/custom-requests');
  const line=step.line[locale];
  const consentAt=line.indexOf(t.consent);
  expect(consentAt,'the line asks for consent').toBeGreaterThan(-1);
  expect(line.indexOf(t.resume),'the line names Resume draft').toBeGreaterThan(-1);
  expect(line.indexOf(LAB_DRAFT),'the line names the Lab walk draft').toBeGreaterThan(-1);
  expect(line.indexOf(t.resume),'Resume draft comes before consent').toBeLessThan(consentAt);
  expect(line.indexOf(LAB_DRAFT),'the draft comes before consent').toBeLessThan(consentAt);

  // The page the step opens, with the one unsent draft listed: the click the line names shows consent.
  await page.setViewportSize({width:1440,height:900});
  await serve(page);
  await page.goto(`/${locale}${step.path}`);
  const list=page.getByRole('list',{name:t.resume,exact:true});
  const listed=list.getByRole('button',{name:LAB_DRAFT,exact:true});
  await expect(listed,'the Lab walk draft is listed under Resume draft').toBeVisible({timeout:20_000});
  await expect(page.getByRole('link',{name:t.consent,exact:true}),'no consent before the draft is opened').toHaveCount(0);
  await listed.click();
  const consent=page.getByRole('link',{name:t.consent,exact:true});
  await expect(consent,'opening the draft shows the consent link').toBeVisible();
  await expect(consent).toHaveAttribute('href',`/${locale}/consent?request=${DRAFT}`);
  await page.screenshot({path:info.outputPath(`lab-step27-draft-${locale}.png`),animations:'disabled'});
 });

 test(`step 31 offers Acting as only where the buyer's page shows it, and a buyer with no business sees none, in ${locale}`,async({page})=>{
  const step=stepOf('buyer-accepts-brand-quote');
  // The line names the choice only as one that shows for a person with a business, never as a step of its own.
  expect(step.line[locale],'the line says the choice shows only when it does').toContain(t.actingAs);
  // The page the step opens, as the buyer with no business: there is no Acting as choice on it.
  await page.setViewportSize({width:1440,height:900});
  await serve(page);
  await page.goto(`/${locale}${step.path}`);
  // Signed in with no quotes yet, the desk says so; the Acting as choice would sit above that.
  await expect(page.getByText(t.empty,{exact:true}).first(),'the buyer\'s brand quotes are drawn').toBeVisible({timeout:20_000});
  await expect(page.locator('.l14-scope'),'the buyer has no Acting as choice').toHaveCount(0);
  await expect(page.getByText(t.actingAs,{exact:true})).toHaveCount(0);
 });
}
