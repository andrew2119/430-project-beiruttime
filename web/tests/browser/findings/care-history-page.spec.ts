import {expect,test} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import {shot} from '../visual/shot';
import en from '../../../features/care-history/en.json';
import ar from '../../../features/care-history/ar.json';

/*
 * The customer's service history with finished jobs on it, and the sign-in a
 * visitor is offered instead. Every record here is sample data.
 */

const api='/api/web/v1';
const PERSON='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const JOB='a3b4c5d6-e7f8-4091-a2b3-c4d5e6f70819';
const PERSONAL='b4c5d6e7-f809-41a2-b3c4-d5e6f708192a';
const PRICE='d6e7f809-1a2b-43c4-95e6-f708192a3b4c';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:PERSON,email:'person@example.test',display_name:'Test Person'},
 principal:{actor:{subject_id:PERSON,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const answers:Record<string,unknown>={
 [`GET ${api}/orders/v1/orders`]:{items:[{id:JOB,order_kind:'service_job',state:'paid_held',total_minor:18000},{id:PERSONAL,order_kind:'customization_job',state:'paid_held',total_minor:42000}]},
 [`GET ${api}/service-operations/v1/history/mine/${JOB}`]:{job_id:JOB,finished:{checked_at:'2026-11-27T15:30:00Z',quote_id:PRICE,business_name:'Hamra Watch House',
  parts:[{reference:'Crown seal',quantity:1,disposition:'installed'},{reference:'Old crown seal',quantity:1,disposition:'removed_return'}]}},
 [`GET ${api}/service-operations/v1/history/mine/${PERSONAL}`]:{job_id:PERSONAL,finished:{checked_at:'2026-10-12T09:00:00Z',quote_id:PERSONAL,business_name:'Achrafieh Atelier of Fine Watchmaking and Restoration',parts:[]}},
 [`GET ${api}/pricing/v1/repair-quotes/${PRICE}`]:{lines:[{id:'line-1',label:'Movement service',mandatory:true},{id:'line-2',label:'New crown seal',mandatory:true}],
  warranty_terms:'Twelve months on the work done.',currency:'USD',decision:{selected_line_ids:['line-1','line-2'],amounts:{payable_minor:18000}}},
 [`GET ${api}/pricing/v1/repair-quotes/${PERSONAL}`]:{lines:[{id:'line-1',label:'Case back engraving',mandatory:true}],warranty_terms:'Six months on the engraving.',currency:'USD',decision:{selected_line_ids:['line-1'],amounts:{payable_minor:42000}}},
};
const fits=()=>document.documentElement.scrollWidth<=window.innerWidth+1;

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en;

 test(`the service history shows finished work in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await page.route('**/api/**',async route=>{
   const request=route.request(),key=`${request.method()} ${new URL(request.url()).pathname}`;
   const body=key===`POST ${api}/identity/v1/accounts/refresh`?session:answers[key];
   await route.fulfill({status:body?200:503,contentType:'application/json',body:JSON.stringify(body??{error:{code:'unavailable',request_id:'finding-test'}})});
  });
  await page.goto(`/${locale}/care/history`);
  const main=page.locator('main'),jobs=main.locator('.bt-care-history-jobs > li');
  await expect(jobs).toHaveCount(2);
  for(const text of ['Hamra Watch House','Crown seal','Movement service','Twelve months on the work done.'])
   await expect(jobs.nth(0).getByText(text,{exact:true}).first()).toBeVisible();
  await expect(jobs.nth(1).getByText(t.noParts,{exact:true})).toBeVisible();
  // The warranty sentence names the price agreed for each job (2026-12-01: it ended at "price:" with no amount).
  await expect(jobs.nth(0)).toContainText(locale==='ar'?'١٨٠٫٠٠ USD':'180.00 USD');
  await expect(jobs.nth(1)).toContainText(locale==='ar'?'٤٢٠٫٠٠ USD':'420.00 USD');
  await expect(main.locator('.bt-state[data-kind="error"]')).toHaveCount(0);
  await expect(main).not.toContainText(JOB.slice(0,8));
  expect(await page.evaluate(fits),'nothing runs off the side').toBe(true);
  await shot(page,`care-history-${locale}-${theme}`,{fullPage:true});
  await page.setViewportSize({width:390,height:844});
  await expect(jobs.nth(0).getByText('Hamra Watch House',{exact:true}).first()).toBeVisible();
  expect(await page.evaluate(fits),'nothing runs off the side of a phone').toBe(true);
  await shot(page,`care-history-phone-${locale}-${theme}`,{fullPage:true});
 });

 // On 2026-12-01 a finished personal job whose price was never recorded said its agreed work "could not be read"
 // and offered a Try again that could not help. A price at neither desk now says nothing was agreed on record.
 test(`a finished job with no recorded agreement says so, without Try again, in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await page.route('**/api/**',async route=>{
   const request=route.request(),key=`${request.method()} ${new URL(request.url()).pathname}`;
   const missing=key.startsWith(`GET ${api}/pricing/v1/`)&&key.endsWith(`/${PERSONAL}`);
   const body=key===`POST ${api}/identity/v1/accounts/refresh`?session:missing?undefined:answers[key];
   await route.fulfill({status:body?200:missing?404:503,contentType:'application/json',
    body:JSON.stringify(body??{error:{code:missing?'not_found':'unavailable',request_id:'finding-test'}})});
  });
  await page.goto(`/${locale}/care/history`);
  const main=page.locator('main'),jobs=main.locator('.bt-care-history-jobs > li');
  await expect(jobs).toHaveCount(2);
  await expect(jobs.nth(0).getByText('Twelve months on the work done.',{exact:true})).toBeVisible();
  await expect(jobs.nth(1).getByText(t.agreementNone,{exact:true})).toBeVisible();
  await expect(jobs.nth(1).getByText(t.agreementUnavailable,{exact:true})).toHaveCount(0);
  await expect(jobs.nth(1).getByRole('button',{name:t.retry})).toHaveCount(0);
  await expect(main.locator('.bt-state[data-kind="error"]')).toHaveCount(0);
  expect(await page.evaluate(fits),'nothing runs off the side').toBe(true);
  await shot(page,`care-history-no-agreement-${locale}-${theme}`,{fullPage:true});
 });

 test(`a visitor is offered sign-in for the service history in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await page.route('**/api/**',route=>route.fulfill({status:401,contentType:'application/json',body:JSON.stringify({error:{code:'unauthenticated',request_id:'finding-test'}})}));
  await page.goto(`/${locale}/care/history`);
  await expect(page.locator('main').getByText(t.guest,{exact:true})).toBeVisible();
  await expect(page.locator('main a[href*="/account"]')).toHaveAttribute('href',`/${locale}/account?next=%2Fcare%2Fhistory`);
  expect(await page.evaluate(fits),'nothing runs off the side').toBe(true);
  await shot(page,`care-history-guest-${locale}-${theme}`,{fullPage:true});
 });
}
