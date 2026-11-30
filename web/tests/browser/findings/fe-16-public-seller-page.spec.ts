import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,localePath,PREFERENCES} from '../fixtures/worst-case';
import {openAtRest} from '../visual/at-rest';
import {copy} from '../../../features/seller-profile/copy';

/*
 * A seller's public page puts its page controls under the listings, never in
 * the header. A control that cannot move is greyed out, and "Try again" is
 * offered only inside the error box. Until the seller read is served, a page
 * that cannot be read says plainly that it is not available yet.
 */

const API='/api/web/v1';
const SELLER='5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e';
const PROFILE=`${API}/identity/public-profiles/${SELLER}`;
const TOTAL=45;

/** A ready profile page echoing the request's own page and operation. */
function profile(url:URL,state='ready'){
 const page=Number(url.searchParams.get('page')??'1');
 const ready=state==='ready';
 const count=Math.max(0,Math.min(20,TOTAL-(page-1)*20));
 return {schema_version:'public-profile.v1',subject_id:SELLER,operation_id:url.searchParams.get('operation_id'),revision:4,state,
  identity:ready?{name:'Hamra Watch House',city:'Beirut',kind:'dealer',verification:'dealer_business_verified',logo:null,banner:null,member_since:'2025-01-01T00:00:00Z'}:null,
  sales:{state,released_count:ready?12:null},
  reviews:{state,distribution:ready?[0,0,1,2,9]:null},
  listings:ready?{state,page,page_size:20,total:TOTAL,items:Array.from({length:count},(_,index)=>({id:`listing-${page}-${index}`,title:`Omega Seamaster ${(page-1)*20+index+1}`}))}:{state,page,page_size:20,total:null,items:[]}};
}

/** Answers the profile read with `answer`, and a signed-out session; anything else is missing. */
async function serve(page:Page,answer:(url:URL)=>{status:number;body:unknown}){
 await page.route('**/api/**',async route=>{
  const url=new URL(route.request().url()),path=url.pathname;
  const {status,body}=path===PROFILE?answer(url):{status:path.endsWith('/accounts/refresh')?401:404,body:{error:{code:'unavailable',request_id:'seller-page'}}};
  await route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
 });
}

for(const {locale,theme} of PREFERENCES){
 const t=copy[locale];
 test.describe(`public seller page in ${locale} ${theme}`,()=>{
  test.beforeEach(async({context,baseURL})=>{await chooseTheme(context,baseURL!,theme);});

  test('puts the page controls under the list and greys the one that cannot move',async({page})=>{
   await serve(page,url=>({status:200,body:profile(url)}));
   await openAtRest(page,localePath(locale,`/sellers/${SELLER}`));
   await expect(page.getByRole('heading',{level:1,name:'Hamra Watch House'})).toBeVisible();
   const list=page.locator('.discovery-history-list');
   await expect(list.locator('li')).toHaveCount(20);
   const pages=page.getByRole('navigation',{name:t.pages});
   const previous=pages.getByRole('button',{name:t.previous}),next=pages.getByRole('button',{name:t.next});
   await expect(previous).toHaveAttribute('aria-disabled','true');
   await expect(next).toHaveAttribute('aria-disabled','false');
   expect(Number(await previous.evaluate(node=>getComputedStyle(node).opacity))).toBeLessThan(1);
   expect(Number(await next.evaluate(node=>getComputedStyle(node).opacity))).toBe(1);
   const listBox=(await list.boundingBox())!,pagesBox=(await pages.boundingBox())!;
   expect(pagesBox.y).toBeGreaterThanOrEqual(listBox.y+listBox.height-1);
   await expect(page.locator('.bt-page-header').getByRole('button')).toHaveCount(0);
   await expect(page.getByRole('button',{name:t.retry})).toHaveCount(0);
   await next.click();
   await expect(page).toHaveURL(/[?&]page=2/);
   await expect(list.locator('li')).toHaveCount(20);
   await expect(previous).toHaveAttribute('aria-disabled','false');
  });

  test('offers to try again only inside the error box',async({page})=>{
   let fail=true;
   await serve(page,url=>fail?{status:503,body:{error:{code:'unavailable',request_id:'seller-page'}}}:{status:200,body:profile(url)});
   await openAtRest(page,localePath(locale,`/sellers/${SELLER}`));
   await expect(page.getByRole('heading',{level:1,name:t.pageUnavailable})).toBeVisible();
   const retry=page.getByRole('button',{name:t.retry});
   await expect(retry).toHaveCount(1);
   await expect(page.getByRole('alert').getByRole('button',{name:t.retry})).toBeVisible();
   await expect(page.getByRole('navigation',{name:t.pages})).toHaveCount(0);
   fail=false;
   await retry.click();
   await expect(page.getByRole('heading',{level:1,name:'Hamra Watch House'})).toBeVisible();
   await expect(page.getByRole('button',{name:t.retry})).toHaveCount(0);
  });

  test('says the page is not available yet while the seller cannot be read',async({page})=>{
   await serve(page,url=>({status:200,body:profile(url,'unavailable')}));
   await openAtRest(page,localePath(locale,`/sellers/${SELLER}`));
   await expect(page.getByRole('heading',{level:1,name:t.pageUnavailable})).toBeVisible();
   await expect(page.getByRole('navigation',{name:t.pages})).toHaveCount(0);
  });
 });
}
