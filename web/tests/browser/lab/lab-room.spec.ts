import {expect,test,type Page} from '@playwright/test';

/*
 * The demo Lab never changes the site. With the Lab on (the demo copy, BT_DEMO_LAB=on), the how to
 * try it panel and the Lab tools bar float over the page: the site keeps exactly the size and place
 * it has with them closed. With both closed, the Lab's launch row may not cover a menu item, a card,
 * a link or button of the page, or the footer line, at the top of a page or scrolled to its end.
 * With the panel hidden there is exactly one button that shows it again, and every Lab button stays
 * whole, in view and on top. All at 1440 and 390, in English and Arabic. The pages are the two the
 * class starts on: the watches list and the kit page the professor's link opens.
 * Runs only where the Lab is drawn: the Demo Lab look workflow serves the build with the Lab on.
 */

test.skip(process.env.BT_DEMO_LAB!=='on','the Lab is drawn only on the demo copy');

const api='/api/web/v1';
const NOW='2026-11-28T10:00:00Z';
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==','base64');
const watches=Array.from({length:9},(_,index)=>({id:`7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c${String(index).padStart(2,'0')}`,revision:1,title:`Sample watch ${index+1}`,brand:'Omega',model:'Speedmaster',location:'Beirut',price:{amount:`${1000+index*100}.00`,currency:'USD'},sale_mode:'fixed',sale_state:'available',thumbnail:null,published_at:'2026-11-01T00:00:00Z',ends_at:null,demo:true}));

const BUYER='0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e';
const session={
 access_token:'test-token',token_type:'Bearer',expires_in:900,
 account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},
 principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},
 access_fingerprint:'fingerprint-1',
};

/** A guest, or a signed-in buyer: the watches list answers, anything else is an outage the page
 * must ride out. */
async function serve(page:Page,signedIn=false){
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
  const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(request.resourceType()==='image')return route.fulfill({contentType:'image/png',body:PNG});
  if(key===`POST ${api}/identity/v1/accounts/refresh`)return signedIn?json(session):json({error:{code:'unauthenticated',request_id:'lab-room'}},401);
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

/** How many pixels of the open panel lie over the open tools bar: the panel must end where the bar begins. */
function panelOverBar(page:Page){
 return page.evaluate(()=>{
  const panel=document.querySelector('.lab-panel')!.getBoundingClientRect(),bar=document.querySelector('.lab-bar')!.getBoundingClientRect();
  return Math.max(0,Math.min(panel.right,bar.right)-Math.max(panel.left,bar.left))*Math.max(0,Math.min(panel.bottom,bar.bottom)-Math.max(panel.top,bar.top));
 });
}

/** Every Lab button that is not whole inside the screen or that something else lies over: the
 * point at its middle must belong to the button itself. */
function hiddenButtons(page:Page){
 return page.evaluate(()=>[...document.querySelectorAll<HTMLElement>('.lab button')].filter(node=>node.getClientRects().length>0).flatMap(button=>{
  const box=button.getBoundingClientRect(),name=(button.getAttribute('aria-label')??button.textContent??'').trim();
  if(box.left<-0.5||box.top<-0.5||box.right>innerWidth+0.5||box.bottom>innerHeight+0.5)return [`${name}: not whole in view`];
  const hit=document.elementFromPoint(box.left+box.width/2,box.top+box.height/2);
  return hit&&button.contains(hit)?[]:[`${name}: under ${hit?.className||hit?.tagName||'nothing'}`];
 }));
}

const SHOW_HOW_TO={en:'Show how to try it',ar:'اعرض خطوات التجربة'} as const;

const WIDTHS=[1440,390] as const;
for(const locale of ['en','ar'] as const)for(const width of WIDTHS){
 const size={width,height:width===390?844:900};

 // With the Lab closed: on first load, before any scroll, and at the end of the page.
 test(`the Lab covers nothing on the watches list in ${locale} at ${width}`,async({page},info)=>{
  await page.setViewportSize(size);
  await serve(page);
  await page.goto(`/${locale}/watches`);
  await expect(page.locator('.discovery-listing').first()).toBeVisible();
  await checkBothEnds(page);
  await page.screenshot({path:info.outputPath(`lab-room-watches-${locale}-${width}.png`),animations:'disabled'});
 });

 test(`the Lab covers nothing on the kit page in ${locale} at ${width}`,async({page},info)=>{
  await page.setViewportSize(size);
  await serve(page);
  await page.goto(`/${locale}/sample-tabs#set=demo`);
  await expect(page.locator('[data-sample-kit="demo"] .bt-card').first()).toBeVisible();
  await checkBothEnds(page);
  await page.screenshot({path:info.outputPath(`lab-room-kit-${locale}-${width}.png`),animations:'disabled'});
 });

 // The Lab tools bar floats on top like the panel: the site measures the same with the Lab closed,
 // the panel open and the tools open, for a guest and a signed-in buyer, and every Lab button
 // stays whole and reachable. On a phone the bar stays a slim strip.
 for(const [name,path,ready] of [['watches list','watches','.discovery-listing'],['kit page','sample-tabs#set=demo','[data-sample-kit="demo"] .bt-card']] as const)for(const who of ['guest','signed in'] as const){
  test(`the Lab tools bar floats over the ${name} and leaves the site its size, ${who}, in ${locale} at ${width}`,async({page},info)=>{
   await page.setViewportSize(size);
   await serve(page,who==='signed in');
   await page.goto(`/${locale}/${path}`);
   // The first page of a fresh build can take a while to draw. The kit page must show its cards,
   // signed in too: its no-set view is a broken kit link, never a page to measure.
   await expect(page.locator(ready).first()).toBeVisible({timeout:20_000});
   const shot=(state:string)=>page.screenshot({path:info.outputPath(`lab-tools-${path.split('#')[0]}-${who.replace(' ','-')}-${state}-${locale}-${width}.png`),animations:'disabled'});
   await expect(page.locator('.lab-panel'),'the how to try it panel shows').toBeVisible();
   const withPanel=await frames(page);
   await hidePanel(page);
   const closed=await frames(page);
   await info.attach(`boxes-${who.replace(' ','-')}-${path.split('#')[0]}-${locale}-${width}`,{body:JSON.stringify({closed,withPanel},null,1),contentType:'application/json'});
   expect(withPanel,'the site keeps its size and place with the panel open').toEqual(closed);
   await openTools(page);
   await shot('open');
   const withTools=await frames(page);
   console.log(`lab boxes ${who} ${path.split('#')[0]} ${locale} ${width}: closed ${JSON.stringify(closed)} panel ${JSON.stringify(withPanel)} tools ${JSON.stringify(withTools)}`);
   // Each rule is read on its own, so a failure names every rule the bar breaks.
   expect.soft(withTools,'the site keeps its size and place with the Lab tools open').toEqual(closed);
   if(width===390){
    const tall=await page.locator('.lab-bar').evaluate(node=>node.getBoundingClientRect().height);
    expect.soft(tall,'on a phone the closed-review tools bar is a slim strip, not a third of the screen').toBeLessThanOrEqual(size.height*0.2);
   }
   expect.soft(await hiddenButtons(page),'every Lab button is whole, in view and on top').toEqual([]);
   await expect.soft(page.locator('.lab button').filter({hasText:SHOW_HOW_TO[locale]}),'one button shows the how to try it panel again').toHaveCount(1);
   await page.locator('.lab-reopen').click();
   await expect(page.locator('.lab-panel'),'the panel opens again in one click').toBeVisible();
   await shot('open-with-panel');
   expect.soft(await frames(page),'and the site still keeps its size with the panel and the tools open').toEqual(closed);
   expect.soft(await hiddenButtons(page),'every Lab button is still whole, in view and on top').toEqual([]);
   expect.soft(await panelOverBar(page),'the panel and the tools bar never lie over each other').toBe(0);
   await page.locator('.lab-bar .lab-close').click();
   await expect(page.locator('.lab-bar'),'the X closes the Lab tools').toHaveCount(0);
   expect(await frames(page),'and closing the tools leaves the site as it was').toEqual(closed);
   // A signed-in kit page draws again once the sign-in is restored; it must still show its set.
   if(path.startsWith('sample-tabs'))await expect(page.locator('[data-sample-kit="demo"] .bt-card').first(),'the kit page keeps its cards to the end').toBeVisible();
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
