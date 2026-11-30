import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,localePath,PREFERENCES} from '../fixtures/worst-case';
import {openAtRest,PHONE_WIDTH} from '../visual/at-rest';
import en from '../../../features/discovery/en.json';
import ar from '../../../features/discovery/ar.json';
import bidEn from '../../../features/auction-management/en.json';
import bidAr from '../../../features/auction-management/ar.json';

/*
 * On a phone the watch page keeps only a slim bar pinned at the bottom with the
 * price and the main action, never a tall title card. A
 * section reached through the bar, or any section heading scrolled to, lands
 * with its heading in full view below whatever stays pinned at the top.
 */

const API='/api/web/v1';
const WATCHES=`${API}/catalog/v1/discovery/watches`;
const ID='7c1e2d3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
const BAR_MAX=88;
const seller={id:'5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e',city:'Beirut',display_name:'Hamra Watch House',kind:'dealer',completed_sales:12,joined_at:'2025-01-01T00:00:00Z',review_distribution:[0,0,1,2,9]};
const watch={id:ID,revision:3,title:'Omega Speedmaster Professional',brand:'Omega',model:'Speedmaster Professional',location:'Beirut',price:{amount:'4250.00',currency:'USD'},sale_mode:'fixed',sale_state:'available',thumbnail:null,published_at:'2026-11-01T00:00:00Z',ends_at:null,demo:false,history_next_cursor:null,history_revision:1,history:[{occurred_at:'2026-10-01T10:00:00Z',summary_en:'Serviced by the brand',summary_ar:'صيانة لدى الشركة المصنّعة',user_note:null}],no_documents:false,reference:'311.30.42.30.01.005',year:2021,component_wear:{case:'Light marks',dial:'None',crystal:'None',bracelet:'Light marks',movement:'Serviced'},description:'Worn twice and kept in its box. '.repeat(8),condition:'Excellent',included_items:['box','papers'],modified:false,modified_parts:[],photos:[],media_state:'available',seller,assurance:{kind:'private_inspection',status:'passed'}};

async function serve(page:Page){
 await page.route('**/api/**',async route=>{
  const url=new URL(route.request().url()),path=url.pathname;
  const reply=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(path===`${WATCHES}/${ID}`)return reply(watch);
  if(path===WATCHES)return reply({items:[],next_cursor:null,server_time:'2026-11-29T10:00:00Z'});
  return reply({error:{code:'unavailable',request_id:'phone-bar'}},path.endsWith('/accounts/refresh')?401:404);
 });
}

/** True when the level-two heading named `name` is on screen and nothing pinned covers its top edge. */
const headingClear=(page:Page,name:string)=>page.evaluate(text=>{
 const heading=[...document.querySelectorAll('h2')].find(node=>node.textContent?.trim()===text);
 if(!heading)return false;
 const box=heading.getBoundingClientRect();
 if(box.top<0||box.bottom>window.innerHeight)return false;
 const hit=document.elementFromPoint(box.left+Math.min(box.width,40)/2,box.top+2);
 return !!hit&&heading.contains(hit);
},name);

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en;
 test.describe(`phone watch bar in ${locale} ${theme}`,()=>{
  test.beforeEach(async({page,context,baseURL})=>{
   test.skip((page.viewportSize()?.width??0)>PHONE_WIDTH,'the bar is a phone layout');
   await chooseTheme(context,baseURL!,theme);
   await serve(page);
   await openAtRest(page,localePath(locale,`/watches/${ID}`));
  });

  test('pins only a slim bar with the price and the main action',async({page})=>{
   const bar=page.getByRole('complementary',{name:t.buyBarLabel});
   await expect(bar).toBeVisible();
   await expect(bar.getByRole('link',{name:t.buyBarFixed})).toBeVisible();
   await expect(bar.locator('strong')).not.toBeEmpty();
   const box=(await bar.boundingBox())!,view=page.viewportSize()!;
   const dock=page.locator('.bt-shell-dock');
   const floor=await dock.isVisible()?(await dock.boundingBox())!.y:view.height;
   expect(box.height).toBeLessThanOrEqual(BAR_MAX);
   expect(Math.abs(box.y+box.height-floor),'the bar rests on the navigation dock, or on the bottom edge without one').toBeLessThanOrEqual(1);
  });

  test('lands a section with its heading in full view',async({page})=>{
   await page.mouse.wheel(0,1400);
   await page.getByRole('complementary',{name:t.buyBarLabel}).getByRole('link',{name:t.buyBarFixed}).click();
   await expect(page).toHaveURL(/#watch-actions$/);
   await expect.poll(()=>headingClear(page,t.saleNow)).toBe(true);
   for(const name of [t.seller,(locale==='ar'?bidAr:bidEn).recordHistory]){
    await page.evaluate(text=>[...document.querySelectorAll('h2')].find(node=>node.textContent?.trim()===text)?.scrollIntoView({block:'start'}),name);
    await expect.poll(()=>headingClear(page,name)).toBe(true);
   }
  });
 });
}
