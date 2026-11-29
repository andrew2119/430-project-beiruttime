import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import en from '../../../features/pricing/quote-en.json';
import ar from '../../../features/pricing/quote-ar.json';

/*
 * An empty offers, brand quotes or repair quotes page says what will appear
 * there and offers exactly one way to start: browse watches that accept
 * offers, ask a brand for a quote, or find a repair service.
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
const empty={items:[],unavailable:[],total:0,page:1,page_size:10};
/* The accepted wording of each page's one action, kept here so a generic label fails. */
const ACCEPTED={
 en:{offers:'Browse watches that accept offers','brand-quotes':'Ask a brand for a quote','repair-quotes':'Find a repair service'},
 ar:{offers:'تصفح الساعات التي تقبل العروض','brand-quotes':'اطلب عرضاً من علامة تجارية','repair-quotes':'ابحث عن خدمة إصلاح'},
};
const answers=(key:string)=>key===`GET ${api}/pricing/v1/offers`?{body:{items:[]}}
 :key===`GET ${api}/pricing/v1/brand-quotes`||key===`GET ${api}/pricing/v1/repair-quotes`?{body:empty}
 :undefined;

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en;
 for(const [route,href] of [['offers','/watches'],['brand-quotes','/custom-requests'],['repair-quotes','/services']] as const){
  const action=ACCEPTED[locale][route];
  test(`an empty ${route} page offers one way to start in ${locale} ${theme}`,async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   await serve(page,true,answers);
   await page.goto(`/${locale}/${route}`);
   const state=page.locator('.bt-state').filter({has:page.getByRole('heading',{name:t.empty})});
   await expect(state).toBeVisible();
   await expect(state.getByText(t.emptyBody,{exact:true})).toBeVisible();
   await expect(state.locator('a,button'),'exactly one action').toHaveCount(1);
   await expect(state.getByRole('link',{name:action,exact:true})).toHaveAttribute('href',`/${locale}${href}`);
   await expect(page.locator('.l14-desk').locator('a,button'),'nothing else on the page asks to be pressed').toHaveCount(1);
  });
 }
}
