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

const SCREENS=[
 {path:'/business',row:businessTabRow,tabs:5,first:'.business-card h2',paging:1},
 {path:'/operations/verification',row:operationsTabRow,tabs:6,first:'.business-list li strong',paging:2},
 {path:'/operations/dashboard',row:operationsTabRow,tabs:6,first:'.ops-queue-grid h2',paging:0},
 {path:'/operations/dashboard/queues/verification',row:operationsTabRow,tabs:6,first:'.ops-records li',paging:0},
 {path:'/operations/moderation',row:operationsTabRow,tabs:6,first:`${TRAY} h2`,paging:0},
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
   await expect.poll(async()=>{const box=await first.boundingBox();return box?box.y+box.height:Infinity;},{message:'the first work item is above the phone dock'}).toBeLessThanOrEqual(dock.y);

   const tops=await tabs.evaluateAll(nodes=>[...new Set(nodes.map(node=>Math.round(node.getBoundingClientRect().top)))]);
   expect(tops,'every tab is on one row').toHaveLength(1);
   await expect(row.locator('[aria-current="page"]'),'the current tab starts in view').toBeInViewport({ratio:0.99});

   await expect(page.locator('.business-paging')).toHaveCount(screen.paging);
   for(const paging of await page.locator('.business-paging').all()){
    const middles=await paging.evaluate(node=>[...node.children].map(child=>{const box=child.getBoundingClientRect();return box.top+box.height/2;}));
    expect(Math.max(...middles)-Math.min(...middles),'paging is one line').toBeLessThanOrEqual(2);
   }
   expect(await page.locator(TRAY).evaluate(node=>node.scrollWidth-node.clientWidth),'nothing widens the page').toBeLessThanOrEqual(0);

   const before=(await row.boundingBox())!.y;
   const scrolled=await page.locator(TRAY).evaluate(node=>{node.scrollTo({top:300,behavior:'instant'});return node.scrollTop;});
   expect(scrolled,'the page is long enough to scroll').toBeGreaterThan(0);
   await expect.poll(async()=>before-(await row.boundingBox())!.y,{message:'the tab row scrolls away with the page'}).toBeGreaterThanOrEqual(scrolled-2);
  });
 }
}
