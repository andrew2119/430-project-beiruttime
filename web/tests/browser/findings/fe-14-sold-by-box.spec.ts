import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,localePath,PREFERENCES} from '../fixtures/worst-case';
import {openAtRest} from '../visual/at-rest';
import en from '../../../features/discovery/en.json';
import ar from '../../../features/discovery/ar.json';
import bidEn from '../../../features/auction-management/en.json';
import bidAr from '../../../features/auction-management/ar.json';

/*
 * The seller box on a watch page is headed "Sold by" and says what kind of
 * seller it is. A dealer or brand is named with its kind; a private seller is
 * named only by kind. A city the seller has not stated is left out instead of
 * shown as missing, and a watch with no recorded history says so in a sentence
 * instead of showing an empty box.
 */

const API='/api/web/v1';
const WATCHES=`${API}/catalog/v1/discovery/watches`;
const ID='7c1e2d3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
const SELLER='5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e';
const dealer={id:SELLER,city:'Beirut - Achrafieh',display_name:'Hamra Watch House',kind:'dealer',completed_sales:12,joined_at:'2025-01-01T00:00:00Z',review_distribution:[0,0,1,2,9]};
const watch=(seller:Record<string,unknown>)=>({id:ID,revision:3,title:'Omega Speedmaster Professional',brand:'Omega',model:'Speedmaster Professional',location:'Beirut - near Hamra',price:{amount:'4250.00',currency:'USD'},sale_mode:'fixed',sale_state:'available',thumbnail:null,published_at:'2026-11-01T00:00:00Z',ends_at:null,demo:false,history_next_cursor:null,history_revision:1,history:[],no_documents:false,reference:'311.30.42.30.01.005',year:2021,component_wear:{},description:'Worn twice and kept in its box.',condition:'Excellent',included_items:['box','papers'],modified:false,modified_parts:[],photos:[],media_state:'available',seller,assurance:{kind:'private_inspection',status:'passed'}});

/** Answers the watch, an empty seller and similar list, and a signed-out session; anything else is missing. */
async function serve(page:Page,detail:unknown){
 await page.route('**/api/**',async route=>{
  const url=new URL(route.request().url()),path=url.pathname;
  const reply=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(path===`${WATCHES}/${ID}`)return reply(detail);
  if(path===WATCHES)return reply({items:[],next_cursor:null,server_time:'2026-11-29T10:00:00Z'});
  return reply({error:{code:'unavailable',request_id:'sold-by'}},path.endsWith('/accounts/refresh')?401:404);
 });
}

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en,bid=locale==='ar'?bidAr:bidEn,city=locale==='ar'?'بيروت':'Beirut';
 test.describe(`sold by box in ${locale} ${theme}`,()=>{
  test.beforeEach(async({context,baseURL})=>{await chooseTheme(context,baseURL!,theme);});

  test('names a dealer with its kind and shows the stated city alone',async({page})=>{
   await serve(page,watch(dealer));
   await openAtRest(page,localePath(locale,`/watches/${ID}`));
   const box=page.getByRole('region',{name:t.seller});
   await expect(box.getByRole('heading',{level:2,name:t.seller})).toBeVisible();
   await expect(box.getByText('Hamra Watch House')).toBeVisible();
   await expect(box.getByText(t.dealer,{exact:true})).toBeVisible();
   await expect(box.locator('dt',{hasText:t.city})).toHaveCount(1);
   await expect(box.locator('dd',{hasText:city})).toHaveText(city);
   await expect(page.getByText('Achrafieh')).toHaveCount(0);
  });

  test('names a private seller by kind only and leaves out an unstated city',async({page})=>{
   await serve(page,watch({...dealer,kind:'private',city:null,display_name:'Rami Haddad'}));
   await openAtRest(page,localePath(locale,`/watches/${ID}`));
   const box=page.getByRole('region',{name:t.seller});
   await expect(box.getByText(t.private,{exact:true})).toBeVisible();
   await expect(page.getByText('Rami Haddad')).toHaveCount(0);
   await expect(box.locator('dt',{hasText:t.city})).toHaveCount(0);
   await expect(box.getByText(t.notStated)).toHaveCount(0);
  });

  test('says when no history is recorded instead of showing an empty box',async({page})=>{
   await serve(page,watch(dealer));
   await openAtRest(page,localePath(locale,`/watches/${ID}`));
   const history=page.getByRole('region',{name:bid.recordHistory});
   await expect(history.getByText(t.noHistory)).toBeVisible();
   await expect(history.locator('li')).toHaveCount(0);
  });
 });
}
