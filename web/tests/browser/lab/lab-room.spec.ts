import {expect,test,type Page} from '@playwright/test';

/*
 * The demo Lab never changes the site. With the Lab on (the demo copy, BT_DEMO_LAB=on), the how to
 * try it panel floats over the page: the site keeps exactly the size and place it has with the panel
 * hidden. With the panel hidden, neither the Lab's launch row nor the Lab tools bar once opened may
 * cover a menu item, a card, a link or button of the page, or the footer line, at the top of a page
 * or scrolled to its end. All at 1440 and 390, in English and Arabic. The pages are the two the
 * class starts on: the watches list and the kit page the professor's link opens.
 * Runs only where the Lab is drawn: the Demo Lab look workflow serves the build with the Lab on.
 */

test.skip(process.env.BT_DEMO_LAB!=='on','the Lab is drawn only on the demo copy');

const api='/api/web/v1';
const NOW='2026-11-28T10:00:00Z';
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==','base64');
const watches=Array.from({length:9},(_,index)=>({id:`7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c${String(index).padStart(2,'0')}`,revision:1,title:`Sample watch ${index+1}`,brand:'Omega',model:'Speedmaster',location:'Beirut',price:{amount:`${1000+index*100}.00`,currency:'USD'},sale_mode:'fixed',sale_state:'available',thumbnail:null,published_at:'2026-11-01T00:00:00Z',ends_at:null,demo:true}));

/** A signed-out visitor: the watches list answers, anything else is an outage the page must ride out. */
async function serve(page:Page){
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
  const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(request.resourceType()==='image')return route.fulfill({contentType:'image/png',body:PNG});
  if(key===`POST ${api}/identity/v1/accounts/refresh`)return json({error:{code:'unauthenticated',request_id:'lab-room'}},401);
  if(key===`GET ${api}/catalog/v1/discovery/watches`)return json({items:watches,next_cursor:null,server_time:NOW});
  return json({error:{code:'unavailable',request_id:'lab-room'}},503);
 });
}

type Box={left:number;top:number;right:number;bottom:number};
type Cover={lab:string;target:string;text:string};

/** Every place where a part of the Lab lies over something of the page a visitor may need. */
function covers(page:Page){
 return page.evaluate(()=>{
  const lab=[...document.querySelectorAll<HTMLElement>('.lab-panel, .lab-launcher, .lab-reopen, .lab-bar')];
  const content=document.querySelector('.bt-shell-content');
  const view={left:0,top:0,right:innerWidth,bottom:innerHeight};
  const cut=(a:Box,b:Box):Box=>({left:Math.max(a.left,b.left),top:Math.max(a.top,b.top),right:Math.min(a.right,b.right),bottom:Math.min(a.bottom,b.bottom)});
  const some=(box:Box)=>box.right-box.left>0.5&&box.bottom-box.top>0.5;
  const targets=[...document.querySelectorAll<HTMLElement>([
   '.bt-shell-rail :is(a, button)','.bt-shell-topbar :is(a, button)','.bt-shell-dock :is(a, button)',
   '.bt-shell-content .bt-card','.bt-shell-content :is(a, button)','.bt-demo-footer',
  ].join(', '))].filter(node=>!node.closest('.lab')&&node.getClientRects().length>0);
  const found:Cover[]=[];
  for(const target of targets){
   // What of the target shows: inside the screen and, for page content, inside the frame that scrolls it.
   let seen=cut(target.getBoundingClientRect(),view);
   if(content?.contains(target))seen=cut(seen,content.getBoundingClientRect());
   if(!some(seen))continue;
   for(const part of lab)if(some(cut(seen,part.getBoundingClientRect())))found.push({lab:part.className,target:target.className||target.tagName,text:(target.textContent??'').trim().slice(0,60)});
  }
  return found;
 });
}

/** The page at its top and scrolled to its end, where the footer line and the last content are. */
async function checkBothEnds(page:Page){
 await hidePanel(page);
 await expect(page.locator('.lab-launcher'),'the Lab button shows').toBeVisible();
 expect(await covers(page),'nothing at the top of the page sits under the Lab').toEqual([]);
 // Scrolled to its end, the footer line shows whole inside the frame and the screen. The page may
 // still settle (a list arriving or a header folding moves the end), so scroll again until it holds;
 // a pixel's give allows for the frame scrolling in whole pixels.
 await expect.poll(()=>page.evaluate(()=>{
  const frame=document.querySelector('.bt-shell-content'),footer=document.querySelector('.bt-demo-footer');
  if(!frame||!footer)return 'no frame or footer';
  frame.scrollTop=frame.scrollHeight;
  const box=footer.getBoundingClientRect(),edge=frame.getBoundingClientRect();
  return box.top>=Math.max(edge.top,0)-1&&box.bottom<=Math.min(edge.bottom,innerHeight)+1?'whole':`cut: footer ${Math.round(box.top)} to ${Math.round(box.bottom)}, frame ${Math.round(edge.top)} to ${Math.round(edge.bottom)}`;
 }),{message:'the footer line shows whole at the end of the page'}).toBe('whole');
 expect(await covers(page),'nothing at the end of the page sits under the Lab').toEqual([]);
}

/** Hides the how to try it panel with its X; it floats over the page by design, so it may cover it. */
async function hidePanel(page:Page){
 const panel=page.locator('.lab-panel');
 await expect(panel,'the how to try it panel shows').toBeVisible();
 await panel.locator('.lab-panel-head .lab-close').click();
 await expect(panel,'the X hides the panel').toHaveCount(0);
}

/** Where the site's frames sit: the content frame and the whole shell, in whole pixels. */
function frames(page:Page){
 return page.evaluate(()=>Object.fromEntries(['.bt-shell','.bt-shell-content','.bt-shell-rail','.bt-shell-topbar','.bt-shell-dock'].map(name=>{
  const node=document.querySelector(name);
  if(!node||node.getClientRects().length===0)return [name,'not drawn'];
  const box=node.getBoundingClientRect();
  return [name,[box.left,box.top,box.width,box.height].map(Math.round).join(' ')];
 })));
}

/** Opens the Lab tools bar from the Lab button, as the presenter does. */
async function openTools(page:Page){
 await page.locator('.lab-launcher').click();
 await expect(page.locator('.lab-bar'),'the Lab tools bar shows').toBeVisible();
}

const WIDTHS=[1440,390] as const;
for(const locale of ['en','ar'] as const)for(const width of WIDTHS){
 const size={width,height:width===390?844:900};

 // Closed, then with the Lab tools bar opened from the Lab button: on first load, before any
 // scroll, and at the end of the page.
 for(const tools of [false,true]){
  const named=tools?' with the Lab tools open':'',file=tools?'-tools':'';

  test(`the Lab covers nothing on the watches list${named} in ${locale} at ${width}`,async({page},info)=>{
   await page.setViewportSize(size);
   await serve(page);
   await page.goto(`/${locale}/watches`);
   await expect(page.locator('.discovery-listing').first()).toBeVisible();
   if(tools)await openTools(page);
   await checkBothEnds(page);
   await page.screenshot({path:info.outputPath(`lab-room-watches${file}-${locale}-${width}.png`),animations:'disabled'});
  });

  test(`the Lab covers nothing on the kit page${named} in ${locale} at ${width}`,async({page},info)=>{
   await page.setViewportSize(size);
   await serve(page);
   await page.goto(`/${locale}/sample-tabs#set=demo`);
   await expect(page.locator('[data-sample-kit="demo"] .bt-card').first()).toBeVisible();
   if(tools)await openTools(page);
   await checkBothEnds(page);
   await page.screenshot({path:info.outputPath(`lab-room-kit${file}-${locale}-${width}.png`),animations:'disabled'});
  });
 }

 for(const [name,path,ready] of [['watches list','watches','.discovery-listing'],['kit page','sample-tabs#set=demo','[data-sample-kit="demo"] .bt-card']] as const){
  test(`the how to try it panel floats over the ${name} and leaves the site its size in ${locale} at ${width}`,async({page},info)=>{
   await page.setViewportSize(size);
   await serve(page);
   await page.goto(`/${locale}/${path}`);
   await expect(page.locator(ready).first()).toBeVisible();
   await expect(page.locator('.lab-panel'),'the how to try it panel shows').toBeVisible();
   const shot=(state:string)=>page.screenshot({path:info.outputPath(`lab-float-${path.split('#')[0]}-${state}-${locale}-${width}.png`),animations:'disabled'});
   const open=await frames(page);
   await shot('open');
   await hidePanel(page);
   const hidden=await frames(page);
   await shot('hidden');
   expect(open,'the site keeps its size and place with the panel open').toEqual(hidden);
   await page.locator('.lab-reopen').click();
   await expect(page.locator('.lab-panel'),'the panel opens again in one click').toBeVisible();
   expect(await frames(page),'and the site still keeps its size').toEqual(hidden);
  });
 }

 test(`the how to try it panel shrinks and opens again in one click in ${locale} at ${width}`,async({page})=>{
  await page.setViewportSize(size);
  await serve(page);
  await page.goto(`/${locale}/watches`);
  const panel=page.locator('.lab-panel');
  await expect(panel).toBeVisible();
  await panel.locator('.lab-panel-head .lab-close').click();
  await expect(panel).toHaveCount(0);
  expect(await covers(page),'the launch row alone covers nothing').toEqual([]);
  await page.locator('.lab-reopen').click();
  await expect(panel).toBeVisible();
 });

 test(`the X closes the how to try it panel on the kit page and it stays closed in ${locale} at ${width}`,async({page})=>{
  await page.setViewportSize(size);
  await serve(page);
  await page.goto(`/${locale}/sample-tabs#set=demo`);
  await expect(page.locator('[data-sample-kit="demo"] .bt-card').first()).toBeVisible();
  const panel=page.locator('.lab-panel');
  await expect(panel,'the panel opens by itself on the kit page').toBeVisible();
  await panel.locator('.lab-panel-head .lab-close').click();
  await expect(panel,'the X closes the panel').toHaveCount(0);
  // Closed means closed: nothing on the kit page opens it again by itself.
  await page.waitForTimeout(1500);
  await expect(panel,'the panel stays closed').toHaveCount(0);
  await expect(page.locator('.lab-reopen'),'the reopen button shows').toBeVisible();
  expect(await covers(page),'the launch row alone covers nothing').toEqual([]);
  // Opening a sample tab, as the kit does, is no arrival on the kit: the closed panel stays closed
  // in the kit tab and in the new tab, which share it.
  const tab=await page.context().newPage();
  await tab.setViewportSize(size);
  await serve(tab);
  await tab.goto(`/${locale}/sample-tabs#set=demo&role=buyer`);
  await expect(tab.locator('.lab-launcher'),'the Lab shows in the sample tab').toBeVisible();
  await tab.waitForTimeout(1500);
  await expect(tab.locator('.lab-panel'),'the panel stays closed in the sample tab').toHaveCount(0);
  await expect(panel,'the panel stays closed on the kit page').toHaveCount(0);
  await tab.close();
  await page.locator('.lab-reopen').click();
  await expect(panel,'the panel opens again in one click').toBeVisible();
 });
}
