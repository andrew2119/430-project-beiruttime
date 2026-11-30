import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,localePath,PREFERENCES} from '../fixtures/worst-case';
import {openAtRest} from '../visual/at-rest';
import en from '../../../features/discovery/en.json';
import ar from '../../../features/discovery/ar.json';

/*
 * "Similar watches" and the seller's other listings never list the watch being
 * viewed. A different listing of the same model says what differs from this
 * one (its city, sale type or price), or that it is another listing of this
 * model when nothing listed differs; a listing of another model has no line.
 */

const API='/api/web/v1';
const WATCHES=`${API}/catalog/v1/discovery/watches`;
const ID='7c1e2d3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
const MODEL='Speedmaster Professional';
const seller={id:'5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e',city:'Beirut',display_name:'Hamra Watch House',kind:'dealer',completed_sales:12,joined_at:'2025-01-01T00:00:00Z',review_distribution:null};
const summary=(id:string,title:string,over:Record<string,unknown>={})=>({id,revision:1,title,brand:'Omega',model:MODEL,location:'Beirut',price:{amount:'4250.00',currency:'USD'},sale_mode:'fixed',sale_state:'available',thumbnail:null,published_at:'2026-11-01T00:00:00Z',ends_at:null,demo:false,...over});
const current=summary(ID,'Omega Speedmaster Professional');
const detail={...current,revision:3,history_next_cursor:null,history_revision:1,history:[],no_documents:false,reference:null,year:null,component_wear:{},description:'',condition:'Excellent',included_items:[],modified:false,modified_parts:[],photos:[],media_state:'available',seller,assurance:{kind:'private_inspection',status:'passed'}};
const elsewhere=summary('8d2e3f4a-5b6c-4d7e-8f9a-0b1c2d3e4f5a','Omega Speedmaster Moonwatch',{location:'Tripoli',price:{amount:'3900.00',currency:'USD'}});
const twin=summary('9e3f4a5b-6c7d-4e8f-9a0b-1c2d3e4f5a6b','Omega Speedmaster Hesalite');
const other=summary('0f4a5b6c-7d8e-4f9a-8b1c-2d3e4f5a6b7c','Omega Seamaster Diver 300M',{model:'Seamaster Diver 300M'});

async function serve(page:Page){
 await page.route('**/api/**',async route=>{
  const url=new URL(route.request().url()),path=url.pathname;
  const reply=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(path===`${WATCHES}/${ID}`)return reply(detail);
  if(path===WATCHES)return reply({items:url.searchParams.has('seller_id')?[current,twin]:[current,elsewhere,twin,other],next_cursor:null,server_time:'2026-11-29T10:00:00Z'});
  return reply({error:{code:'unavailable',request_id:'similar'}},path.endsWith('/accounts/refresh')?401:404);
 });
}

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en;
 test.describe(`similar watches in ${locale} ${theme}`,()=>{
  test.beforeEach(async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   await serve(page);
   await openAtRest(page,localePath(locale,`/watches/${ID}`));
  });

  test('never lists the watch being viewed',async({page})=>{
   const similar=page.getByRole('region',{name:t.similar});
   await expect(similar.locator('.discovery-similar-item')).toHaveCount(3);
   await expect(similar.locator(`a[href$="/watches/${ID}"]`)).toHaveCount(0);
   const others=page.getByRole('region',{name:t.sellerListings});
   await expect(others.locator('.discovery-similar-item')).toHaveCount(1);
   await expect(others.locator(`a[href$="/watches/${ID}"]`)).toHaveCount(0);
  });

  test('says what differs on a listing of the same model',async({page})=>{
   const similar=page.getByRole('region',{name:t.similar});
   const item=(title:string)=>similar.locator('.discovery-similar-item').filter({has:page.getByRole('link',{name:title})});
   const moved=item(elsewhere.title).locator('.discovery-help');
   await expect(moved).toContainText(t.differsCity.replace('{city}',locale==='ar'?'طرابلس':'Tripoli'));
   await expect(moved).toContainText(t.differsPrice.split('{price}')[0]!);
   await expect(moved).not.toContainText(t.differsMode.split('{mode}')[0]!);
   await expect(item(twin.title).locator('.discovery-help')).toHaveText(t.sameModel);
   await expect(item(other.title).locator('.discovery-help')).toHaveCount(0);
  });
 });
}
