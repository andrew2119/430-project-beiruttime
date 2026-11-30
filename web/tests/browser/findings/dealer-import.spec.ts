import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import {shot} from '../visual/shot';
import {phoneShot} from '../helpers/phone-shot';
import {copy} from '../../../features/dealer-import/copy';

/* Dealer stock import: what a visitor is told, and a dealer's list becoming drafts. Sample data only. */

const api='/api/web/v1';
const PERSON='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const SHOP='8192a3b4-c5d6-4e7f-8091-a2b3c4d5e6f7';
const LISTING='a3b4c5d6-e7f8-4091-a2b3-c4d5e6f70819';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:PERSON,email:'person@example.test',display_name:'Test Person'},
 principal:{actor:{subject_id:PERSON,session_id:'session-1',organization_id:null},roles:['dealer'],permissions:[],organizations:[SHOP],
 organization_grants:[{organization_id:SHOP,roles:['dealer'],permissions:['business.stock.write']}]},access_fingerprint:'fingerprint-1'};
const result={schema_version:'dealer-import.v1',operation_id:'operation-1',subject_id:null,watch_id:null,actor_id:PERSON,organization_id:SHOP,expected_revision:0,
 state:'succeeded',revision:1,pending_reason:null,next_actor:null,next_review_at:null,total:3,offset:0,limit:50,
 items:[{row:1,state:'draft',listing_id:LISTING},{row:2,state:'invalid',listing_id:null},{row:3,state:'duplicate',listing_id:null}]};
const list='brand,model,reference,year,condition,location,price_usd,serial\nSample,Field Automatic,S-100,2019,Good,Beirut,420.00,SN-0001';

async function serve(page:Page,signedIn:boolean){
 const sent:string[]=[];
 await page.route('**/api/**',async route=>{
  const request=route.request(),key=`${request.method()} ${new URL(request.url()).pathname}`;
  let body:unknown;
  if(key===`POST ${api}/identity/v1/accounts/refresh`)body=signedIn?session:undefined;
  else if(key===`GET ${api}/identity/v1/businesses/${SHOP}`)body={id:SHOP,public_name:'Sample Watches'};
  else if(signedIn&&key===`POST ${api}/catalog/v1/seller/imports`){sent.push(request.postData()??'');body=result;}
  const status=body?200:!signedIn?401:503;
  await route.fulfill({status,contentType:'application/json',body:JSON.stringify(body??{error:{code:status===401?'unauthorized':'unavailable',request_id:'finding-test'}})});
 });
 return sent;
}
const fits=(page:Page)=>page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1);

for(const {locale,theme} of PREFERENCES){
 const t=copy[locale as 'en'|'ar'];
 const name=(page:string)=>`import-${page}-${locale}-${theme}`;

 test(`a visitor to stock import is asked to sign in, in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,false);
  await page.goto(`/${locale}/seller/import`);
  const main=page.locator('main');
  await expect(main.getByText(t.signInTitle,{exact:true})).toBeVisible();
  await expect(main.getByRole('link',{name:t.signIn})).toHaveAttribute('href',`/${locale}/account?next=%2Fseller%2Fimport`);
  expect(await fits(page),'nothing runs off the side').toBe(true);
  await shot(page,name('visitor'),{fullPage:true});
 });

 test(`a dealer's list becomes private drafts, in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const sent=await serve(page,true);
  await page.goto(`/${locale}/seller/import`);
  const main=page.locator('main');
  await expect(main.getByText('Sample Watches').first()).toBeVisible();
  await expect(main.getByText(t.empty,{exact:true})).toBeVisible();
  expect(await fits(page),'nothing runs off the side').toBe(true);
  await shot(page,name('form'),{fullPage:true});
  await phoneShot(page,name('form'));
  await main.getByRole('textbox',{name:t.table}).fill(list);
  await main.getByRole('button',{name:t.send}).click();
  await expect(main.getByText(t.registration,{exact:true})).toBeVisible();
  await expect(main.getByRole('link',{name:t.open})).toHaveAttribute('href',`/${locale}/seller/listings/${LISTING}?organization_id=${SHOP}`);
  await expect(main.getByText(t.duplicate,{exact:true})).toBeVisible();
  expect(sent).toEqual([list]);
  expect(await fits(page),'nothing runs off the side').toBe(true);
  await shot(page,name('results'),{fullPage:true});
  await phoneShot(page,name('results'));
 });
}
