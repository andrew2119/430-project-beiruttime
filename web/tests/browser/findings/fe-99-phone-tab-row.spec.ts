import {expect,test,type Page} from '@playwright/test';
import {operationsTabRow,OPERATOR,serveOperations} from '../fixtures/operations';
import {TRAY} from '../helpers/header-fold';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * FE-99: on a phone the business and operations tab bars are one row that is
 * swiped sideways and scrolls away with the page, and paging fits on one line,
 * so the first thing to work on is on the first screen.
 */

test.use({viewport:{width:390,height:844}});

const BUSINESS_TABS={en:['Directory','Contacts','My reviews','Colleagues','Verification'],ar:['الدليل','جهات الاتصال','مراجعاتي','الزملاء','التحقق']} as const;

const businessTabRow=(page:Page)=>page.locator('nav.business-tabs');

async function expectOneLinePaging(page:Page,count:number){
 await expect(page.locator('.business-paging')).toHaveCount(count);
 for(const paging of await page.locator('.business-paging').all()){
  const middles=await paging.evaluate(node=>[...node.children].map(child=>{const box=child.getBoundingClientRect();return box.top+box.height/2;}));
  expect(Math.max(...middles)-Math.min(...middles),'paging is one line').toBeLessThanOrEqual(2);
  const unbroken=await paging.locator('p').evaluate(node=>{const range=document.createRange();range.selectNodeContents(node);const parts=[...range.getClientRects()];return Math.max(...parts.map(part=>part.top))<Math.min(...parts.map(part=>part.bottom));});
  expect(unbroken,'the count does not wrap').toBe(true);
 }
}

const SCREENS=[
 {path:'/business',row:businessTabRow,tabs:5,first:'.business-card h2',paging:1},
 {path:'/operations/verification',row:operationsTabRow,tabs:6,first:'.business-list li strong',paging:2},
 {path:'/operations/dashboard',row:operationsTabRow,tabs:6,first:'.ops-queue-grid h2',paging:0},
 {path:'/operations/dashboard/queues/verification',row:operationsTabRow,tabs:6,first:'.ops-records li',paging:0},
 {path:'/operations/moderation',row:operationsTabRow,tabs:6,first:`${TRAY} h2`,paging:0},
 {path:'/operations/auction-exceptions',row:operationsTabRow,tabs:6,first:'main h2',paging:0,short:true},
 {path:'/operations/audit',row:operationsTabRow,tabs:6,first:'main h2',paging:0,short:true},
] as const;

for(const {locale,theme} of PREFERENCES){
 for(const screen of SCREENS){
  test(`the phone tab row of ${screen.path} leaves room for the work in ${locale} ${theme}`,async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   await serveOperations(page,OPERATOR);
   await page.goto(`/${locale}${screen.path}`);
   const row=screen.row(page),tabs=row.locator('a');
   await expect(tabs).toHaveCount(screen.tabs);
   if(screen.path==='/business')await expect(tabs).toHaveText([...BUSINESS_TABS[locale]]);

   const first=page.locator(screen.first).first();
   await expect(first).toBeVisible();
   const dock=(await page.locator('.bt-shell-dock').boundingBox())!;
   const tray=page.locator(TRAY),top=(await tray.boundingBox())!.y;
   await expect.poll(async()=>{const box=await first.boundingBox();return !!box&&box.y>=top&&box.y+box.height<=dock.y;},{message:'the first work item is whole on the first screen, above the phone dock'}).toBe(true);

   const tops=await tabs.evaluateAll(nodes=>[...new Set(nodes.map(node=>Math.round(node.getBoundingClientRect().top)))]);
   expect(tops,'every tab is on one row').toHaveLength(1);
   await expect(row.locator('[aria-current="page"]'),'the current tab starts in view').toBeInViewport({ratio:0.99});

   expect(await row.evaluate(node=>getComputedStyle(node).overflowX),'the row can be swiped').toMatch(/^(auto|scroll)$/);
   await tabs.last().evaluate((tab,node)=>{const outer=node!.getBoundingClientRect(),own=tab.getBoundingClientRect();node!.scrollBy({left:own.left+own.width/2-outer.left-outer.width/2,behavior:'instant'});},await row.elementHandle());
   await expect(tabs.last(),'a sideways swipe reaches the last tab').toBeInViewport({ratio:0.99});
   expect(await tray.evaluate(node=>node.scrollTop),'a sideways swipe leaves the page where it is').toBe(0);

   await expectOneLinePaging(page,screen.paging);
   expect(await tray.evaluate(node=>node.scrollWidth-node.clientWidth),'nothing widens the page').toBeLessThanOrEqual(0);

   // A page that fits the screen has nothing to scroll away.
   if('short' in screen)return;
   const before=(await row.boundingBox())!.y;
   const scrolled=await tray.evaluate(node=>{node.scrollTo({top:300,behavior:'instant'});return node.scrollTop;});
   expect(scrolled,'the page is long enough to scroll').toBeGreaterThan(0);
   await expect.poll(async()=>before-(await row.boundingBox())!.y,{message:'the tab row scrolls away with the page'}).toBeGreaterThanOrEqual(scrolled-2);
  });
 }
 test(`a later business tab starts in view without moving the page in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serveOperations(page,OPERATOR);
  await page.goto(`/${locale}/business/membership`);
  const row=businessTabRow(page);
  await expect(row.locator('a')).toHaveCount(5);
  await expect(row.locator('[aria-current="page"]')).toBeInViewport({ratio:0.99});
  expect(await page.locator(TRAY).evaluate(node=>node.scrollTop)).toBe(0);
 });
 test(`paging stays on one line on a 360 wide phone in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await page.setViewportSize({width:360,height:780});
  await chooseTheme(context,baseURL!,theme);
  await serveOperations(page,OPERATOR);
  await page.goto(`/${locale}/operations/verification`);
  await expectOneLinePaging(page,2);
  expect(await page.locator(TRAY).evaluate(node=>node.scrollWidth-node.clientWidth),'nothing widens the page').toBeLessThanOrEqual(0);
 });
}
