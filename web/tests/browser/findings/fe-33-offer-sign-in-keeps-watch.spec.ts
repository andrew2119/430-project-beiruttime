import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import en from '../../../features/pricing/quote-en.json';
import ar from '../../../features/pricing/quote-ar.json';
import accountEn from '../../../features/identity/en.json';
import accountAr from '../../../features/identity/ar.json';

/*
 * A guest who follows a watch's "Make an offer" link meets the one sign-in
 * wall, and signing in returns them to the offer form for that same watch. A
 * link without a well-formed watch returns them to their offers instead.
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
 let signed=signedIn;
 await page.clock.setFixedTime(NOW);
 await page.route('**/api/**',async route=>{
  const request=route.request(),address=new URL(request.url()),key=`${request.method()} ${address.pathname}`;
  const body=request.postData()?JSON.parse(request.postData()!):undefined;
  seen.push({key,address,body});
  const login=key===`POST ${api}/identity/v1/accounts/login`;if(login&&!signed)signed=true;
  const reply=login||key===`POST ${api}/identity/v1/accounts/refresh`?signed?{body:session(Array.isArray(signed)?signed:[])}:{status:401,body:{error:{code:'unauthenticated',request_id:'finding-test'}}}
   :signed?answer(key,address,body)??unavailable:unavailable;
  await route.fulfill({status:reply.status??200,contentType:'application/json',body:JSON.stringify(reply.body)});
 });
 return seen;
}
const LISTING='2b3c4d5e-6f70-4a81-9b2c-3d4e5f6a7b8c';
const ORG='8192a3b4-c5d6-4e7f-8091-a2b3c4d5e6f7';
const listing={id:LISTING,revision:3,status:'published',facts:{brand:'Omega',model:'Speedmaster Professional',currency:'USD',price_minor:500000,sale_mode:'offer'},is_demo:true};
const answers=(key:string)=>key===`GET ${api}/catalog/v1/listings/${LISTING}`?{body:listing}
 :key===`GET ${api}/orders/v1/listings/${LISTING}/availability`?{body:{listing_id:LISTING,status:'available',sale_mode:'seller_base'}}
 :key===`GET ${api}/pricing/v1/offers`?{body:{items:[]}}
 :undefined;

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en,account=locale==='ar'?accountAr:accountEn;
 test(`sign-in returns a guest to the offer form for the same watch in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,false,()=>undefined);
  await page.goto(`/${locale}/offers?listing=${LISTING}`);
  const wall=page.getByRole('region',{name:account.wallTitle});
  await expect(wall.getByText(account.wallOffers,{exact:true})).toBeVisible();
  const next=encodeURIComponent(`/offers?listing=${LISTING}`);
  await expect(wall.getByRole('link'),'the two ways forward and nothing else').toHaveCount(2);
  await expect(wall.getByRole('link',{name:account.signin,exact:true})).toHaveAttribute('href',`/${locale}/account?next=${next}`);
  await expect(wall.getByRole('link',{name:account.register,exact:true})).toHaveAttribute('href',`/${locale}/account?mode=register&next=${next}`);
  await expect(page.locator('.l14-desk').getByRole('textbox'),'no form before sign-in').toHaveCount(0);
 });

 test(`signing in lands the guest on the offer form for that watch in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,false,answers);
  await page.goto(`/${locale}/offers?listing=${LISTING}`);
  await page.getByRole('region',{name:account.wallTitle}).getByRole('link',{name:account.signin,exact:true}).click();
  const form=page.locator('.account-form');
  await form.locator('input[name="email"]').fill('buyer@example.test');
  await form.locator('input[name="password"]').fill('correct horse battery staple');
  await form.getByRole('button',{name:account.signinSubmit,exact:true}).click();
  await expect(page).toHaveURL(new RegExp(`/${locale}/offers\\?listing=${LISTING}$`));
  await expect(page.locator('[data-offer-compose]').getByText('Omega · Speedmaster Professional')).toBeVisible();
 });

 for(const route of ['brand-quotes','repair-quotes'] as const){
  test(`sign-in keeps the chosen business on ${route} in ${locale} ${theme}`,async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   await serve(page,false,()=>undefined);
   await page.goto(`/${locale}/${route}?organization_id=${ORG}`);
   await expect(page.getByRole('region',{name:account.wallTitle}).getByRole('link',{name:account.signin,exact:true})).toHaveAttribute('href',`/${locale}/account?next=${encodeURIComponent(`/${route}?organization_id=${ORG}`)}`);
  });
 }

 test(`a malformed watch link shows a signed-in buyer their offers in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,true,answers);
  await page.goto(`/${locale}/offers?listing=not-a-watch`);
  await expect(page.locator('.l14-desk').getByRole('heading',{name:t.empty})).toBeVisible();
  await expect(page.locator('[data-offer-compose]'),'no form for an unknown watch').toHaveCount(0);
 });

 test(`a malformed watch link returns a guest to their offers in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,false,()=>undefined);
  await page.goto(`/${locale}/offers?listing=not-a-watch`);
  await expect(page.getByRole('region',{name:account.wallTitle}).getByRole('link',{name:account.signin,exact:true})).toHaveAttribute('href',`/${locale}/account?next=${encodeURIComponent('/offers')}`);
 });
}
