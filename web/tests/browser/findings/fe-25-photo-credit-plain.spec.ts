import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,localePath,PREFERENCES} from '../fixtures/worst-case';
import {openAtRest} from '../visual/at-rest';
import en from '../../../features/discovery/en.json';
import ar from '../../../features/discovery/ar.json';

/*
 * A watch photo carries one short credit, "Photo: Joe Haupt, CC BY-SA 2.0",
 * in the page's language, with a link to Image credits; the raw licence text,
 * its web addresses and processing notes never show. The location shows the
 * city alone. Enlarging the photo opens a dialog titled with the watch name
 * that fits the whole photo, keeps focus inside, holds the page behind still,
 * sits above the phone bar, closes with Escape and hands focus back.
 */

const API='/api/web/v1';
const WATCHES=`${API}/catalog/v1/discovery/watches`;
const ID='7c1e2d3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
const TITLE='Omega Speedmaster Professional';
const CREDIT='Joe Haupt · https://www.flickr.com/photos/51764518@N02/ · CC BY-SA 2.0 · https://creativecommons.org/licenses/by-sa/2.0/ · Cropped and resized';
const seller={id:'5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e',city:'Beirut',display_name:'Hamra Watch House',kind:'dealer',completed_sales:12,joined_at:'2025-01-01T00:00:00Z',review_distribution:null};
const watch={id:ID,revision:3,title:TITLE,brand:'Omega',model:'Speedmaster Professional',location:'Beirut - near Hamra',price:{amount:'4250.00',currency:'USD'},sale_mode:'fixed',sale_state:'available',thumbnail:null,published_at:'2026-11-01T00:00:00Z',ends_at:null,demo:true,history_next_cursor:null,history_revision:1,history:[],no_documents:false,reference:null,year:null,component_wear:{},description:'Worn twice and kept in its box.',condition:'Excellent',included_items:[],modified:false,modified_parts:[],photos:[{id:'photo-1',url:'/demo/watches/omega-x33-mars.jpg',alt:'Omega watch on a desk',alt_ar:'ساعة أوميغا على مكتب',credit:CREDIT}],media_state:'available',seller,assurance:{kind:'private_inspection',status:'passed'}};

async function serve(page:Page){
 await page.route('**/api/**',async route=>{
  const url=new URL(route.request().url()),path=url.pathname;
  const reply=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(path===`${WATCHES}/${ID}`)return reply(watch);
  if(path===WATCHES)return reply({items:[],next_cursor:null,server_time:'2026-11-29T10:00:00Z'});
  return reply({error:{code:'unavailable',request_id:'photo-credit'}},path.endsWith('/accounts/refresh')?401:404);
 });
}

/** Where the page behind the dialog is scrolled to: the window and the main tray. */
const scrolled=(page:Page)=>page.evaluate(()=>[window.scrollY,document.querySelector('#main-content')?.scrollTop??0]);

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en;
 const credit=t.credit.replace('{author}','Joe Haupt').replace('{licence}','CC BY-SA 2.0');
 test.describe(`photo credit in ${locale} ${theme}`,()=>{
  test.beforeEach(async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   await serve(page);
   await openAtRest(page,localePath(locale,`/watches/${ID}`));
  });

  test('shows one short credit with a link to Image credits and the city alone',async({page})=>{
   const gallery=page.getByRole('region',{name:t.photo});
   await expect(gallery.locator('.discovery-credit')).toContainText(credit);
   await expect(gallery.getByText(/https?:\/\//)).toHaveCount(0);
   await expect(page.getByText('Cropped and resized')).toHaveCount(0);
   await expect(page.getByText('near Hamra')).toHaveCount(0);
   const box=(await gallery.locator('.discovery-credit').boundingBox())!;
   const line=await gallery.locator('.discovery-credit').evaluate(node=>parseFloat(getComputedStyle(node).lineHeight));
   expect(box.height).toBeLessThanOrEqual(line*2+1);
   await gallery.getByRole('link',{name:t.imageCreditsLink}).click();
   await expect(page).toHaveURL(new RegExp(`/${locale}/image-credits$`));
   await expect(page.getByRole('heading',{level:1})).toBeVisible();
  });

  test('enlarges into a dialog named for the watch that fits the whole photo',async({page})=>{
   const zoom=page.getByRole('button',{name:t.zoom});
   await zoom.click();
   const dialog=page.getByRole('dialog',{name:TITLE});
   await expect(dialog).toBeVisible();
   await expect(dialog.getByRole('heading',{name:TITLE})).toBeVisible();
   const image=dialog.locator('img.ui-image-frame-img');
   await expect(image).toBeVisible();
   expect(await image.evaluate(node=>getComputedStyle(node).objectFit)).toBe('contain');
   const view=page.viewportSize()!,frame=(await dialog.boundingBox())!,photo=(await image.boundingBox())!;
   expect(photo.y).toBeGreaterThanOrEqual(frame.y-1);
   expect(photo.y+photo.height).toBeLessThanOrEqual(Math.min(frame.y+frame.height,view.height)+1);
   expect(photo.x).toBeGreaterThanOrEqual(frame.x-1);
   expect(photo.x+photo.width).toBeLessThanOrEqual(frame.x+frame.width+1);
  });

  test('keeps focus inside, holds the page still, sits above the bar and hands focus back',async({page})=>{
   const zoom=page.getByRole('button',{name:t.zoom});
   await zoom.focus();
   await page.keyboard.press('Enter');
   const dialog=page.getByRole('dialog',{name:TITLE});
   await expect(dialog).toBeVisible();
   for(let step=0;step<6;step++){
    await page.keyboard.press('Tab');
    expect(await dialog.evaluate(node=>node.contains(document.activeElement))).toBe(true);
   }
   const before=await scrolled(page);
   const frame=(await dialog.boundingBox())!;
   await page.mouse.move(frame.x+frame.width/2,frame.y+frame.height/2);
   await page.mouse.wheel(0,800);
   await page.waitForTimeout(200);
   expect(await scrolled(page)).toEqual(before);
   const view=page.viewportSize()!;
   const close=(await dialog.getByRole('button',{name:t.close}).boundingBox())!;
   const points=[[close.x+close.width/2,close.y+close.height/2],[frame.x+frame.width/2,Math.min(frame.y+frame.height,view.height)-4]];
   for(const [x,y] of points)expect(await page.evaluate(([px,py])=>!!document.querySelector('[role="dialog"]')?.contains(document.elementFromPoint(px!,py!)),[x,y])).toBe(true);
   await page.keyboard.press('Escape');
   await expect(dialog).toHaveCount(0);
   await expect(zoom).toBeFocused();
  });
 });
}
