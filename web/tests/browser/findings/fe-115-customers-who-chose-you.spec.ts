import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import en from '../../../features/pricing/quote-en.json';
import ar from '../../../features/pricing/quote-ar.json';

/*
 * A business owner who switches brand or repair quotes to their business sees
 * a section for the customers who chose them, and an empty one says where those
 * requests will appear instead of inviting the business to ask itself for a
 * quote. The personal view keeps its own empty state and one action.
 */

const NOW=new Date('2026-11-28T10:00:00Z');
const api='/api/web/v1';
const BUYER='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const session=(organizations:string[]=[])=>({access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations,organization_grants:[]},access_fingerprint:'fingerprint-1'});
type Answer={status?:number;body:unknown};
const unavailable:Answer={status:503,body:{error:{code:'unavailable',request_id:'finding-test'}}};
/** Signs the buyer in (or leaves a guest signed out) and answers the page's own requests; anything else is an outage. */
async function serve(page:Page,signedIn:boolean|string[],answer:(key:string,address:URL,body:unknown)=>Answer|undefined){
 const seen:{key:string;address:URL;body:unknown}[]=[];
 await page.clock.setFixedTime(NOW);
 await page.route('**/api/**',async route=>{
  const request=route.request(),address=new URL(request.url()),key=`${request.method()} ${address.pathname}`;
  const body=request.postData()?JSON.parse(request.postData()!):undefined;
  seen.push({key,address,body});
  const reply=key===`POST ${api}/identity/v1/accounts/refresh`?signedIn?{body:session(Array.isArray(signedIn)?signedIn:[])}:{status:401,body:{error:{code:'unauthenticated',request_id:'finding-test'}}}
   :signedIn?answer(key,address,body)??unavailable:unavailable;
  await route.fulfill({status:reply.status??200,contentType:'application/json',body:JSON.stringify(reply.body)});
 });
 return seen;
}
const ORG='8192a3b4-c5d6-4e7f-8091-a2b3c4d5e6f7';
const empty={items:[],unavailable:[],total:0,page:1,page_size:10};
const answers=(key:string)=>key===`GET ${api}/pricing/v1/brand-quotes`||key===`GET ${api}/pricing/v1/repair-quotes`?{body:empty}:undefined;

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en;
 for(const [route,personalAction] of [['brand-quotes',t.emptyBrandAction],['repair-quotes',t.emptyRepairAction]] as const){
  test(`a business sees the customers who chose it on ${route} in ${locale} ${theme}`,async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   const seen=await serve(page,[ORG],answers);
   await page.goto(`/${locale}/${route}`);
   const desk=page.locator('.l14-desk');
   await expect(desk.getByRole('heading',{name:t.empty})).toBeVisible();
   await expect(desk.getByRole('link',{name:personalAction})).toBeVisible();
   await expect(desk.getByRole('radio',{name:t.personal})).toBeChecked();

   await desk.getByRole('radio',{name:t.business}).check();
   const chosen=desk.locator('.bt-state').filter({has:page.getByRole('heading',{name:t.chosenTitle})});
   await expect(chosen).toBeVisible();
   await expect(chosen.getByText(t.chosenEmpty,{exact:true})).toBeVisible();
   await expect(chosen.locator('a,button'),'a business is not invited to ask itself for a quote').toHaveCount(0);
   await expect(desk.getByRole('link',{name:personalAction})).toHaveCount(0);
   await expect(page).toHaveURL(new RegExp(`organization_id=${ORG}`));
   expect(seen.some(read=>read.key===`GET ${api}/pricing/v1/${route}`&&read.address.searchParams.get('organization_id')===ORG),'the business list is read for the business').toBe(true);
  });

  test(`a business link opens straight on the customers who chose it on ${route} in ${locale} ${theme}`,async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   await serve(page,[ORG],answers);
   await page.goto(`/${locale}/${route}?organization_id=${ORG}`);
   await expect(page.locator('.l14-desk').getByRole('heading',{name:t.chosenTitle})).toBeVisible();
   await expect(page.locator('.l14-desk').getByRole('radio',{name:t.business})).toBeChecked();
  });
 }
}
