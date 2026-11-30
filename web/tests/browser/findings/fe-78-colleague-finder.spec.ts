import {expect,test,type Page,type TestInfo} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * FE-78: an owner picks their own business by name, sees colleagues by name and
 * finds a new one by email. The platform team sees members by name. No account
 * or business reference is shown at desktop or phone width.
 */

const api='/api/web/v1';
const REFERENCE=/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const uuid=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const EMAIL='lina@example.test';
const BUSINESS=uuid(1),OWNER=uuid(2),COLLEAGUE=uuid(3),STRANGER=uuid(4),OPERATOR=uuid(5);
const person=(id:string,organization:string|null,role:string,permissions:string[]=[])=>({access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id,email:'person@example.test',display_name:'Test Person'},principal:{actor:{subject_id:id,session_id:`session-${id}`,organization_id:organization},roles:[role],permissions,organizations:organization?[organization]:[],organization_grants:organization?[{organization_id:organization,roles:[role],permissions:[]}]:[]},access_fingerprint:`fingerprint-${id}`});
const owner=person(OWNER,BUSINESS,'dealer'),operator=person(OPERATOR,null,'operator',['identity.membership.manage']);

const COPY={
 en:{reload:'Reload current records',again:'Search for someone else',business:'Sample Cedar Watches',colleague:'Sample Colleague Karim',stranger:'Sample Colleague Lina',open:'Show colleagues',find:'Find this person',confirm:'Yes, choose their access',picker:'Business',owned:'Business you own',job:'Open job',replacement:'Responsible replacement'},
 ar:{reload:'إعادة تحميل السجلات الحالية',again:'البحث عن شخص آخر',business:'ساعات الأرز التجريبية',colleague:'كريم زميل تجريبي',stranger:'لينا زميلة تجريبية',open:'عرض الزملاء',find:'البحث عن هذا الشخص',confirm:'نعم، اختر صلاحياته',picker:'النشاط التجاري',owned:'النشاط التجاري الذي تملكه',job:'مهمة مفتوحة',replacement:'البديل المسؤول'},
} as const;
type Words=(typeof COPY)[keyof typeof COPY];

/** Answers the page's own requests with one sample business and its colleague. */
async function serve(page:Page,who:unknown,words:Words){
 const mine=who===owner;
 await page.route('**/api/**',async route=>{
  const request=route.request(),url=new URL(request.url()),key=`${request.method()} ${url.pathname}`;
  const root=`${api}/identity/v2`,workspace=`${root}/business-staff/workspaces/${BUSINESS}`;
  let answer:{status:number;body:unknown}={status:503,body:{error:{code:'unavailable',request_id:'support-test'}}};
  const ok=(body:unknown)=>({status:200,body});
  if(key===`POST ${api}/identity/v1/accounts/refresh`)answer=ok(who);
  else if(key===`GET ${root}/businesses/mine`)answer=ok({items:mine?[{id:BUSINESS,name:words.business,kind:'dealer',role:'owner',capabilities:['sales']}]:[],total:mine?1:0});
  else if(key===`GET ${root}/businesses`)answer=ok({items:[{id:BUSINESS,public_name:words.business,kind:'dealer',capabilities:['sales'],state:'active',revision:1,sample:true,platform_onboarded:true,authenticated_business:true,independent_watch_authentication_required:false}],total:1,page:1,page_size:25});
  else if(key===`GET ${root}/businesses/${BUSINESS}/memberships`)answer=ok({items:[{id:uuid(11),business_id:BUSINESS,subject_id:COLLEAGUE,display_name:words.colleague,capabilities:['business.records.read'],qualifications:[],intervention_scope:words.business,state:'active',revision:1}],total:1,page:1,page_size:25});
  else if(key===`GET ${workspace}`)answer=ok({organization_id:BUSINESS,actor_id:OWNER,can_manage:true,ceiling_revision:1,ceiling:['business.records.read','business.stock.write'],responsibilities_current:true,jobs:[{job_id:uuid(21),responsible_id:COLLEAGUE,revision:1}],replacements:[{subject_id:COLLEAGUE,display_name:words.colleague,revision:1}],items:[{subject_id:COLLEAGUE,display_name:words.colleague,email:'karim@example.test',revision:1,state:'active',permissions:['business.records.read'],ordinary:true}],total:1,page:1,page_size:25});
  else if(key===`POST ${workspace}/people`)answer=ok({items:request.postDataJSON()?.email===EMAIL?[{id:STRANGER,display_name:words.stranger,membership:null}]:[]});
  await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
 });
}

/** One picture at the width under review, with nothing wider than the screen. */
async function picture(page:Page,info:TestInfo,name:string){
 await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
 await page.screenshot({path:info.outputPath(`${name}.png`),fullPage:true,animations:'disabled'});
}

for(const {locale,theme} of PREFERENCES)for(const width of [1440,390]){
 const words=COPY[locale],size={width,height:width===390?844:900};

 test(`an owner manages colleagues by name in ${locale} ${theme} at ${width}`,async({page,context,baseURL},info)=>{
  await page.setViewportSize(size);
  await chooseTheme(context,baseURL!,theme);
  await serve(page,owner,words);
  await page.goto(`/${locale}/business/membership`);
  const main=page.locator('main');
  await expect(main.getByRole('combobox',{name:new RegExp(`^${words.owned}`)})).toContainText(words.business);
  await main.getByRole('button',{name:words.open,exact:true}).click();
  await expect(main.getByRole('heading',{level:2,name:words.colleague})).toBeVisible();
  await expect(main.locator('p').filter({hasText:words.job}).filter({hasText:words.colleague})).toBeVisible();
  await main.locator('input[name="email"]').fill(EMAIL);
  await main.getByRole('button',{name:words.find,exact:true}).click();
  await expect(main.getByRole('button',{name:words.confirm,exact:true})).toBeVisible();
  await expect(main.getByText(words.stranger,{exact:true})).toBeVisible();
  // A raised button paints its face on ::after.
  const button=(name:string)=>main.getByRole('button',{name,exact:true});
  const face=(name:string)=>button(name).evaluate(node=>getComputedStyle(node,'::after').backgroundColor);
  const shape=async(name:string,variant:'default'|'outline')=>{
   await expect(button(name),name).toHaveAttribute('data-raised','');
   await expect(button(name),name).toHaveAttribute('data-variant',variant);
   await expect.poll(()=>face(name),`${name} has a painted face`).not.toBe('rgba(0, 0, 0, 0)');
  };
  // Only the next step is filled; reloading and starting over are the secondary button.
  await shape(words.confirm,'default');
  const primary=await face(words.confirm);
  for(const quiet of [words.reload,words.again]){
   await shape(quiet,'outline');
   await expect.poll(()=>face(quiet),quiet).not.toBe(primary);
  }
  expect(await main.innerText(),'no reference is shown').not.toMatch(REFERENCE);
  await picture(page,info,`fe-78-owner-${locale}-${theme}-${width}`);
  await main.getByRole('button',{name:words.confirm,exact:true}).click();
  await expect(main.getByRole('heading',{level:2,name:words.stranger})).toBeVisible();
  await shape(words.again,'outline');
  await expect.poll(()=>face(words.again),words.again).not.toBe(primary);
  await main.getByRole('combobox',{name:new RegExp(`^${words.replacement}`)}).first().click();
  await expect(page.getByRole('option',{name:words.colleague,exact:true})).toBeVisible();
  await page.keyboard.press('Escape');
  expect(await main.innerText(),'no reference is shown').not.toMatch(REFERENCE);
 });

 test(`the platform team sees members by name in ${locale} ${theme} at ${width}`,async({page,context,baseURL},info)=>{
  await page.setViewportSize(size);
  await chooseTheme(context,baseURL!,theme);
  await serve(page,operator,words);
  await page.goto(`/${locale}/business/membership`);
  const main=page.locator('main');
  await main.getByRole('combobox',{name:new RegExp(`^${words.picker}`)}).click();
  await page.getByRole('option',{name:words.business,exact:true}).click();
  await expect(page.locator('.bt-popover')).toHaveCount(0);
  await main.getByRole('button',{name:words.open,exact:true}).click();
  await expect(main.getByRole('heading',{level:2,name:words.colleague})).toBeVisible();
  expect(await main.innerText(),'no reference is shown').not.toMatch(REFERENCE);
  await picture(page,info,`fe-78-platform-${locale}-${theme}-${width}`);
 });
}
