import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import en from '../../../features/pricing/quote-en.json';
import ar from '../../../features/pricing/quote-ar.json';

/*
 * A guest who follows a watch's "Make an offer" link meets one sign-in step,
 * and signing in returns them to the offer form for that same watch. A link
 * without a well-formed watch returns them to their offers instead.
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
const LISTING='2b3c4d5e-6f70-4a81-9b2c-3d4e5f6a7b8c';

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en;
 test(`sign-in returns a guest to the offer form for the same watch in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,false,()=>undefined);
  await page.goto(`/${locale}/offers?listing=${LISTING}`);
  const gate=page.locator('.bt-state').filter({hasText:t.signInBody});
  await expect(gate.getByRole('heading',{name:t.signIn})).toBeVisible();
  const signIn=gate.getByRole('link',{name:t.signIn});
  await expect(signIn,'one way forward').toHaveCount(1);
  await expect(signIn).toHaveAttribute('href',`/${locale}/account?next=${encodeURIComponent(`/offers?listing=${LISTING}`)}`);
  await expect(page.locator('.l14-desk').getByRole('textbox'),'no form before sign-in').toHaveCount(0);
 });

 test(`a malformed watch link returns a guest to their offers in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,false,()=>undefined);
  await page.goto(`/${locale}/offers?listing=not-a-watch`);
  const gate=page.locator('.bt-state').filter({hasText:t.signInBody});
  await expect(gate.getByRole('link',{name:t.signIn})).toHaveAttribute('href',`/${locale}/account?next=${encodeURIComponent('/offers')}`);
 });
}
