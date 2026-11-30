import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import {shot} from '../visual/shot';
import {notes,pageCopy} from '../../../features/fit-measurement/copy';
import {copy as start} from '../../../features/care-start/copy';

/*
 * There was no page for a buyer whose bracelet is too tight: its address answered
 * "not found". The page saves the wrist size with a request for extra links.
 */

const care='/api/web/v1/service-operations/v1',identity='/api/web/v1/identity/v1';
const PERSON='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d',WATCH='7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',BRAND='6c1e4d2f-3b5a-4c7d-9e8f-1a2b3c4d5e6f';
const NAME='Atelier Cedar';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:PERSON,email:'person@example.test',display_name:'Test Person'},principal:{actor:{subject_id:PERSON,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const mine={request_id:'1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b',watch_id:WATCH,organization_id:BRAND,customer_id:PERSON,business_name:NAME,capabilities:['bracelet_fit']};

/** Signs a buyer in with one open request; saving answers with the record the service would keep. */
async function serve(page:Page,sent:Record<string,unknown>[],reads:string[]){
 let record:unknown=null;
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname;
  const scope={subject_id:PERSON,watch_id:WATCH,organization_id:BRAND};
  if(path===`${care}/fit-measurement/records`){
   const command=request.postDataJSON();sent.push(command);
   const kept={...command};delete kept.circumference;delete kept.unit;
   record={...kept,actor_id:PERSON,state:'recorded',revision:command.expected_revision+1,circumference_mm:175,recorded_at:'2026-11-30T05:00:00+00:00',pending_reason:null,next_actor:null,next_review_at:null};
  }
  if(path===`${care}/fit-measurement/context`)reads.push(path);
  const answer=path===`${identity}/accounts/refresh`?{status:200,body:session}
   :path===`${care}/care-cases/current`?{status:200,body:{case:mine}}
   :path===`${care}/fit-measurement/context`?{status:200,body:{...scope,source_revision:1,record}}
   :path===`${care}/fit-measurement/records`?{status:200,body:record}
   :{status:503,body:{error:{code:'unavailable',request_id:'support-test'}}};
  await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
 });
}

const sizes=[{width:1440,height:900},{width:390,height:844}];

for(const {locale,theme} of PREFERENCES){
 const t=pageCopy(locale,true),n=notes[locale];

 test(`a buyer asks for extra links in ${locale} ${theme}`,async({page,context,baseURL})=>{
  const sent:Record<string,unknown>[]=[],reads:string[]=[];
  await chooseTheme(context,baseURL!,theme);
  await serve(page,sent,reads);
  const response=await page.goto(`/${locale}/care/enlargement`);
  expect(response?.ok()).toBe(true);
  const main=page.locator('#main-content');
  await expect(main.getByRole('heading',{level:1,name:t.title,exact:true})).toBeVisible();
  await expect(main).toContainText(NAME);
  await main.getByLabel(t.size).fill('17.5');
  const readsBeforeSave=reads.length;
  await main.getByRole('button',{name:t.save,exact:true}).click();
  await expect(main).toContainText(t.saved);
  await expect(main).toContainText(n.linksAsked);
  expect(sent).toHaveLength(1);
  await expect.poll(()=>reads.length,'the saved record is read again for the fit page').toBeGreaterThan(readsBeforeSave);
  expect(sent[0].direction).toBe('add_links');
  await expect(main.getByRole('link',{name:n.visit,exact:true})).toHaveAttribute('href',`/${locale}/appointments`);
  await expect(main).not.toContainText(BRAND);
  for(const size of sizes){
   await page.setViewportSize(size);
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
   await shot(page,`f54-enlargement-saved-${locale}-${theme}-${size.width}`,{fullPage:true});
  }
 });

 test(`a guest is offered sign-in on the extra links page in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await page.route('**/api/**',route=>route.fulfill({status:401,contentType:'application/json',body:JSON.stringify({error:{code:'unauthorized',request_id:'support-test'}})}));
  const response=await page.goto(`/${locale}/care/enlargement`);
  expect(response?.ok()).toBe(true);
  const main=page.locator('#main-content');
  await expect(main).toContainText(start[locale].enlargement.signInTitle);
  await expect(main.getByRole('link',{name:start[locale].signIn,exact:true})).toHaveAttribute('href',new RegExp('care(%2F|/)enlargement'));
  for(const size of sizes){
   await page.setViewportSize(size);
   await shot(page,`f54-enlargement-guest-${locale}-${theme}-${size.width}`,{fullPage:true});
  }
 });
}
