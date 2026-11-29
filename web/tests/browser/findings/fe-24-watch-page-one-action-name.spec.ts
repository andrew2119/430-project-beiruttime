import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,localePath,PREFERENCES} from '../fixtures/worst-case';
import {openAtRest,PHONE_WIDTH} from '../visual/at-rest';
import en from '../../../features/discovery/en.json';
import ar from '../../../features/discovery/ar.json';
import buyEn from '../../../features/buy-now/en.json';
import buyAr from '../../../features/buy-now/ar.json';

/*
 * A watch page says "Loading this watch…" while it loads, and calls its one
 * fixed-price action by one name everywhere: the buy box heading, its button
 * and the phone bar all read "Buy now", with the line saying to reserve it now
 * and pay within the stated deadline.
 */

const API='/api/web/v1';
const WATCHES=`${API}/catalog/v1/discovery/watches`;
const ID='7c1e2d3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
const seller={id:'5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e',city:'Beirut',display_name:'Hamra Watch House',kind:'dealer',completed_sales:12,joined_at:'2025-01-01T00:00:00Z',review_distribution:null};
const watch={id:ID,revision:3,title:'Omega Speedmaster Professional',brand:'Omega',model:'Speedmaster Professional',location:'Beirut',price:{amount:'4250.00',currency:'USD'},sale_mode:'fixed',sale_state:'available',thumbnail:null,published_at:'2026-11-01T00:00:00Z',ends_at:null,demo:false,history_next_cursor:null,history_revision:1,history:[],no_documents:false,reference:null,year:null,component_wear:{},description:'',condition:'Excellent',included_items:[],modified:false,modified_parts:[],photos:[],media_state:'available',seller,assurance:{kind:'private_inspection',status:'passed'}};

/** Answers the watch (after `held` settles), its availability, empty lists and a signed-out session. */
async function serve(page:Page,held:Promise<void>=Promise.resolve()){
 await page.route('**/api/**',async route=>{
  const url=new URL(route.request().url()),path=url.pathname;
  const reply=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(path===`${WATCHES}/${ID}`){await held;return reply(watch);}
  if(path===WATCHES)return reply({items:[],next_cursor:null,server_time:'2026-11-29T10:00:00Z'});
  if(path===`${API}/orders/v1/listings/${ID}/availability`)return reply({watch_id:ID,listing_id:ID,sale_mode:'fixed',status:'available',revision:1});
  return reply({error:{code:'unavailable',request_id:'one-name'}},path.endsWith('/accounts/refresh')?401:404);
 });
}

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en,buy=locale==='ar'?buyAr:buyEn;
 test.describe(`watch page wording in ${locale} ${theme}`,()=>{
  test.beforeEach(async({context,baseURL})=>{await chooseTheme(context,baseURL!,theme);});

  test('says it is loading this watch',async({page})=>{
   let release=()=>{};
   await serve(page,new Promise<void>(resolve=>{release=resolve;}));
   await page.goto(localePath(locale,`/watches/${ID}`));
   await expect(page.getByRole('status',{name:t.watchLoading})).toBeAttached();
   release();
   await expect(page.getByRole('heading',{level:1,name:watch.title})).toBeVisible();
  });

  test('calls the fixed-price action by one name',async({page})=>{
   await serve(page);
   await openAtRest(page,localePath(locale,`/watches/${ID}`));
   expect(buy.title).toBe(buy.eyebrow);
   expect(t.buyBarFixed).toBe(buy.title);
   const slot=page.locator('.checkout-slot');
   if(await slot.count()){
    await expect(slot.getByText(buy.available)).toBeVisible();
    await expect(slot.getByRole('link',{name:buy.title})).toBeVisible();
   }
   const bar=page.getByRole('complementary',{name:t.buyBarLabel});
   if((page.viewportSize()?.width??0)<=PHONE_WIDTH){
    // The bar steps aside while the buy box is on screen, so it never covers it, and returns once the box is scrolled past.
    await page.locator('#watch-actions').scrollIntoViewIfNeeded();
    await expect(bar).toBeHidden();
    await page.evaluate(()=>window.scrollTo(0,document.getElementById('watch-actions')!.getBoundingClientRect().bottom+window.scrollY+8));
    await expect(bar.getByRole('link',{name:t.buyBarFixed})).toBeVisible();
   }
   else await expect(bar).toBeHidden();
   for(const old of ['Exclusive Buy Now','Reserve your watch','Finding available watches'])await expect(page.getByText(old)).toHaveCount(0);
  });
 });
}
