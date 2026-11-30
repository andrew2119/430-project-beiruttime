import {expect,test,type Locator,type Page} from '@playwright/test';
import {chooseTheme,localePath,PREFERENCES} from '../fixtures/worst-case';
import {openAtRest,PHONE_WIDTH} from '../visual/at-rest';
import en from '../../../features/discovery/en.json';
import ar from '../../../features/discovery/ar.json';
import bidEn from '../../../features/auction-management/en.json';
import bidAr from '../../../features/auction-management/ar.json';

/*
 * The price and the way to buy come right after the title and photo. On a
 * desktop the buy box sits in the right-hand column (the left in Arabic) and
 * stays in view while the details scroll past; on a phone it follows the photo
 * and a slim bottom bar keeps the price and main button in reach. "Similar
 * watches" is always the last section.
 */

const API='/api/web/v1';
const WATCHES=`${API}/catalog/v1/discovery/watches`;
const ID='7c1e2d3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
const seller={id:'5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e',city:'Beirut',display_name:'Hamra Watch House',kind:'dealer',completed_sales:12,joined_at:'2025-01-01T00:00:00Z',review_distribution:[0,0,1,2,9]};
const summary=(id:string,title:string,model:string)=>({id,revision:1,title,brand:'Omega',model,location:'Beirut',price:{amount:'3900.00',currency:'USD'},sale_mode:'fixed',sale_state:'available',thumbnail:null,published_at:'2026-11-01T00:00:00Z',ends_at:null,demo:false});
const watch={...summary(ID,'Omega Speedmaster Professional','Speedmaster Professional'),revision:3,price:{amount:'4250.00',currency:'USD'},history_next_cursor:null,history_revision:1,history:[{occurred_at:'2026-10-01T10:00:00Z',summary_en:'Serviced by the brand',summary_ar:'صيانة لدى الشركة المصنّعة',user_note:null}],no_documents:false,reference:'311.30.42.30.01.005',year:2021,component_wear:{case:'Light marks',dial:'None',crystal:'None',bracelet:'Light marks',movement:'Serviced'},description:'Worn twice and kept in its box. '.repeat(12),condition:'Excellent',included_items:['box','papers'],modified:true,modified_parts:['Aftermarket strap','Replacement crown'],photos:[{id:'photo-1',url:'/demo/watches/omega-x33-mars.jpg',alt:'Omega watch on a desk',alt_ar:'ساعة أوميغا على مكتب',credit:'Joe Haupt · CC BY-SA 2.0'}],media_state:'available',seller,assurance:{kind:'private_inspection',status:'passed'}};
const similar=[summary('8d2e3f4a-5b6c-4d7e-8f9a-0b1c2d3e4f5a','Omega Seamaster Diver 300M','Seamaster Diver 300M'),summary('9e3f4a5b-6c7d-4e8f-9a0b-1c2d3e4f5a6b','Omega Constellation','Constellation')];

async function serve(page:Page){
 await page.route('**/api/**',async route=>{
  const url=new URL(route.request().url()),path=url.pathname;
  const reply=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(path===`${WATCHES}/${ID}`)return reply(watch);
  if(path===WATCHES)return reply({items:url.searchParams.has('seller_id')?[]:similar,next_cursor:null,server_time:'2026-11-29T10:00:00Z'});
  return reply({error:{code:'unavailable',request_id:'buy-box'}},path.endsWith('/accounts/refresh')?401:404);
 });
}

const box=async(locator:Locator)=>(await locator.boundingBox())!;

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en;
 test.describe(`buy box in ${locale} ${theme}`,()=>{
  test.beforeEach(async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   await serve(page);
   await openAtRest(page,localePath(locale,`/watches/${ID}`));
  });

  test('shows the price in the buy box and keeps Similar watches last',async({page})=>{
   const buy=page.getByRole('region',{name:t.saleNow});
   await expect(buy.locator('.discovery-buy-price')).not.toBeEmpty();
   const sections=await page.locator('#main-content h2').evaluateAll(nodes=>nodes.map(node=>node.textContent?.trim()??''));
   expect(sections.at(-1)).toBe(t.similar);
   expect(sections.indexOf(t.saleNow)).toBeLessThan(sections.indexOf(t.seller));
   const gallery=await box(page.getByRole('region',{name:t.photo}));
   const buying=await box(buy);
   const similarTop=(await box(page.getByRole('region',{name:t.similar}))).y;
   expect(similarTop).toBeGreaterThan((await box(page.getByRole('region',{name:t.seller}))).y);
   if((page.viewportSize()?.width??0)<=PHONE_WIDTH){
    expect(buying.y).toBeGreaterThanOrEqual(gallery.y+gallery.height-1);
    expect(buying.y).toBeLessThan((await box(page.getByRole('region',{name:t.seller}))).y);
   }
  });

  test('keeps the buy box beside the details on a desktop',async({page})=>{
   test.skip((page.viewportSize()?.width??0)<=PHONE_WIDTH,'the buy column is a desktop layout');
   const buy=page.getByRole('region',{name:t.saleNow});
   const gallery=await box(page.getByRole('region',{name:t.photo})),buying=await box(buy);
   if(locale==='ar')expect(buying.x+buying.width).toBeLessThanOrEqual(gallery.x+1);
   else expect(buying.x).toBeGreaterThanOrEqual(gallery.x+gallery.width-1);
   expect(Math.abs(buying.y-gallery.y)).toBeLessThanOrEqual(2);
   await expect(page.getByRole('complementary',{name:t.buyBarLabel})).toBeHidden();
   // Scroll to the middle of the details: past the photo, with more of them still below.
   await page.getByRole('heading',{level:2,name:t.modifications}).scrollIntoViewIfNeeded();
   expect((await box(page.getByRole('region',{name:t.photo}))).y).toBeLessThan(0);
   await page.waitForTimeout(300);
   const held=await box(buy),view=page.viewportSize()!;
   expect(held.y).toBeGreaterThanOrEqual(0);
   expect(held.y).toBeLessThan(view.height/2);
   const top=await buy.evaluate(node=>{const rect=node.getBoundingClientRect();const hit=document.elementFromPoint(rect.left+rect.width/2,rect.top+4);return !!hit&&node.contains(hit);});
   expect(top).toBe(true);
  });

  test('keeps the price and main button in a bottom bar on a phone',async({page})=>{
   test.skip((page.viewportSize()?.width??0)>PHONE_WIDTH,'the bottom bar is a phone layout');
   const bar=page.getByRole('complementary',{name:t.buyBarLabel});
   await page.getByRole('heading',{level:2,name:(locale==='ar'?bidAr:bidEn).recordHistory}).scrollIntoViewIfNeeded();
   await expect(bar).toBeInViewport();
   await expect(bar.locator('strong')).toHaveText(await page.locator('.discovery-buy-price').innerText());
   await expect(bar.getByRole('link',{name:t.buyBarFixed})).toHaveAttribute('href','#watch-actions');
  });
 });
}
