import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,localePath,PREFERENCES} from '../fixtures/worst-case';
import {openAtRest} from '../visual/at-rest';
import {copy} from '../../../features/seller-profile/copy';

/*
 * A seller's public page puts its page controls under the watches, never in the
 * header, and offers only the move that can be made. "Try again" is offered only
 * inside the error box, including while the seller record cannot be read.
 */

const API='/api/web/v1';
const SELLER='5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e';
const PROFILE=`${API}/identity/v1/public-profiles/${SELLER}`;
const STOCK=`${API}/catalog/v1/discovery/watches`;
const NAME='Hamra Watch House';

function profile(url:URL,state='ready'){
 const ready=state==='ready';
 return {schema_version:'public-profile.v1',subject_id:SELLER,operation_id:url.searchParams.get('operation_id'),revision:4,state,
  identity:ready?{name:NAME,city:'Beirut',kind:'dealer',verification:'dealer_business_verified',logo:null,banner:null,member_since:'2025-01-01T00:00:00Z'}:null,
  sales:{state,released_count:ready?12:null},
  reviews:{state,distribution:ready?[0,0,1,2,9]:null},
  listings:{state,page:Number(url.searchParams.get('page')??'1'),page_size:20,total:ready?0:null,items:[]}};
}
const watch=(index:number)=>({id:`stock-${index}`,revision:1,title:`Omega Seamaster ${index}`,brand:'Omega',model:'Seamaster',location:'Beirut',sale_mode:'fixed',sale_state:'available',
 price:{amount:'4250.00',currency:'USD'},thumbnail:null,published_at:'2026-11-01T00:00:00Z',ends_at:null,demo:false});
/** Two pages of the seller's watches: the first names the next one, the second ends. */
const stock=(url:URL)=>{
 const second=url.searchParams.get('cursor')==='second';
 return {items:second?[watch(4)]:[watch(1),watch(2),watch(3)],next_cursor:second?null:'second',server_time:'2026-11-29T10:00:00Z'};
};

/** Answers the profile read with `answer`, the seller's watches and a signed-out session; anything else is missing. */
async function serve(page:Page,answer:(url:URL)=>{status:number;body:unknown}){
 await page.route('**/api/**',async route=>{
  const url=new URL(route.request().url()),path=url.pathname;
  const {status,body}=path===PROFILE?answer(url):path===STOCK?{status:200,body:stock(url)}
   :{status:path.endsWith('/accounts/refresh')?401:404,body:{error:{code:'unavailable',request_id:'seller-page'}}};
  await route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
 });
}

for(const {locale,theme} of PREFERENCES){
 const t=copy[locale];
 test.describe(`public seller page controls in ${locale} ${theme}`,()=>{
  test.beforeEach(async({context,baseURL})=>{await chooseTheme(context,baseURL!,theme);});

  test('puts the page controls under the watches and offers only the move it can make',async({page})=>{
   await serve(page,url=>({status:200,body:profile(url)}));
   await openAtRest(page,localePath(locale,`/sellers/${SELLER}`));
   await expect(page.getByRole('heading',{name:NAME,exact:true})).toBeVisible();
   const cards=page.locator('.discovery-listing');
   await expect(cards).toHaveCount(3);
   const pages=page.getByRole('navigation',{name:t.stock,exact:true});
   const more=pages.getByRole('button',{name:t.more,exact:true}),first=pages.getByRole('button',{name:t.first,exact:true});
   await expect(more).toBeVisible();
   await expect(first).toHaveCount(0);
   const lastBox=(await cards.last().boundingBox())!,pagesBox=(await pages.boundingBox())!;
   expect(pagesBox.y).toBeGreaterThanOrEqual(lastBox.y+lastBox.height-1);
   await expect(page.locator('.bt-page-header').getByRole('button')).toHaveCount(0);
   await expect(page.getByRole('button',{name:t.retry,exact:true})).toHaveCount(0);
   await more.click();
   await expect(cards).toHaveCount(1);
   await expect(more).toHaveCount(0);
   await first.click();
   await expect(cards).toHaveCount(3);
  });

  test('offers to try again only inside the error box',async({page})=>{
   let fail=true;
   await serve(page,url=>fail?{status:503,body:{error:{code:'unavailable',request_id:'seller-page'}}}:{status:200,body:profile(url)});
   await openAtRest(page,localePath(locale,`/sellers/${SELLER}`));
   await expect(page.getByRole('heading',{name:t.failedTitle})).toBeVisible();
   const retry=page.getByRole('button',{name:t.retry,exact:true});
   await expect(retry).toHaveCount(1);
   await expect(page.getByRole('alert').getByRole('button',{name:t.retry,exact:true})).toBeVisible();
   await expect(page.locator('.discovery-listing')).toHaveCount(0);
   fail=false;
   await retry.click();
   await expect(page.getByRole('heading',{name:NAME,exact:true})).toBeVisible();
   await expect(retry).toHaveCount(0);
  });

  test('offers another try while the seller record cannot be read',async({page})=>{
   await serve(page,url=>({status:200,body:profile(url,'unavailable')}));
   await openAtRest(page,localePath(locale,`/sellers/${SELLER}`));
   await expect(page.getByRole('heading',{name:t.failedTitle})).toBeVisible();
   await expect(page.getByRole('alert').getByRole('button',{name:t.retry,exact:true})).toBeVisible();
   await expect(page.locator('.discovery-listing')).toHaveCount(0);
  });
 });
}
