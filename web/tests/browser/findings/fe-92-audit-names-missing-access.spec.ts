import {expect,test,type Locator,type Page,type TestInfo} from '@playwright/test';
import {copy} from '../../../features/audit-references/copy';
import {operationsTabRow,OPERATOR,serveOperations} from '../fixtures/operations';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * FE-92: audit history says who it is for. An operator without audit access
 * reads that in plain words and can go to the desk. An auditor chooses a
 * business by name, a period and an outcome, reads each change in plain words
 * and finds the references in its details.
 */

const AUDITOR={...OPERATOR,principal:{...OPERATOR.principal,permissions:['audit.references.read']}};
const uuid=(group:number)=>`${String(group).padStart(8,'0')}-2a4d-4e6f-8a9b-000000000001`;
const NAMES=['Cedar Hours','Harbour Time'];

const change=(group:number,organization:string,state:string,reason:string,at:string)=>({
 operation_id:uuid(group),subject_id:uuid(group+1),watch_id:null,actor_id:uuid(group+2),organization_id:organization,
 expected_revision:1,state,revision:2,occurred_at:at,reason_code:reason,reason_reference:uuid(group+3),
 pending_reason:state==='pending'?'owner_pending':null,
 next_actor:state==='pending'?uuid(group+4):null,next_review_at:state==='pending'?'2026-11-30T09:00:00Z':null,
});
const changes=(organization:string)=>[
 change(10,organization,'accepted','review_recorded','2026-11-28T08:15:00Z'),
 change(20,organization,'denied','permission_changed','2026-11-27T14:40:00Z'),
 change(30,organization,'pending','awaiting_owner','2026-11-26T19:05:00Z'),
];

/** One business with review changes, no order changes and a service record that cannot be read. Answers what was asked, and keeps each request. */
async function serveAudit(page:Page){
 const asked:URL[]=[];
 await serveOperations(page,AUDITOR);
 await page.route(url=>url.pathname==='/api/web/v1/identity/v2/businesses',route=>route.fulfill({json:{
  items:NAMES.map((public_name,index)=>({id:uuid(index+1),public_name})),page:1,page_size:25,total:NAMES.length}}));
 await page.route(url=>url.pathname.startsWith('/api/web/v1/communications/v1/audit-references'),route=>{
  const url=new URL(route.request().url()),query=url.searchParams;
  const organization=query.get('organization_id')!,source=query.get('source')!;
  asked.push(url);
  if(url.pathname.includes('/operations/'))return route.fulfill({json:{schema_version:'audit-references.v1',source,state:'ready',
   item:changes(organization).find(item=>url.pathname.endsWith(item.operation_id))}});
  const items=changes(organization).filter(item=>!query.get('outcome')||item.state===query.get('outcome'));
  const state=source==='trust'?'ready':source==='orders'?'empty':'unavailable';
  return route.fulfill({json:{schema_version:'audit-references.v1',operation_id:query.get('operation_id'),results:[{source,state,
   page:state==='ready'?{schema_version:'audit-references.v1',operation_id:query.get('operation_id'),organization_id:organization,reader_id:uuid(1),
    query:Object.fromEntries(query),revision:3,items,total:items.length,next_offset:null}:null}]}});
 });
 return asked;
}

const fits=(page:Page)=>expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth),'no sideways scroll').toBeLessThanOrEqual(0);

// Each picture is taken at the desktop size and again at phone width, where the page must not scroll sideways.
async function shot(page:Page,info:TestInfo,name:string,fullPage=true,at?:Locator){
 const wide=page.viewportSize()!;
 for(const [suffix,size] of [['',wide],['-390',{width:390,height:844}]] as const){
  await page.setViewportSize(size);
  await fits(page);
  await at?.evaluate(node=>node.scrollIntoView({block:'center'}));
  await page.screenshot({path:`test-results/shots/${info.project.name}/${name}${suffix}.png`,animations:'disabled',fullPage});
 }
 await page.setViewportSize(wide);
}

for(const {locale,theme} of PREFERENCES){
 const t=copy[locale];
 test(`an operator without audit access is told so in ${locale} ${theme}`,async({page,context,baseURL},info)=>{
  await chooseTheme(context,baseURL!,theme);
  await serveOperations(page,OPERATOR);
  await page.goto(`/${locale}/operations/audit`);
  await expect(page.getByRole('heading',{level:1})).toHaveText(t.title);
  await expect(page.getByText(t.noAccess)).toBeVisible();
  await expect(page.getByRole('link',{name:t.openDesk})).toHaveAttribute('href',`/${locale}/operations/dashboard`);
  await expect(operationsTabRow(page)).toHaveCount(1);
  await expect(page.locator('form')).toHaveCount(0);
  await fits(page);
  await shot(page,info,`audit-no-access-${locale}-${theme}`);
 });

 test(`an auditor reads a business history in ${locale} ${theme}`,async({page,context,baseURL},info)=>{
  await chooseTheme(context,baseURL!,theme);
  const asked=await serveAudit(page);
  const listing=()=>asked.filter(url=>!url.pathname.includes('/operations/')&&url.searchParams.get('source')==='trust').at(-1)!.searchParams;
  await page.goto(`/${locale}/operations/audit`);
  await expect(page.getByRole('radio',{name:t.periodWeek})).toBeChecked();
  await page.getByRole('radio',{name:t.periodDates}).click();
  await expect(page.locator('input[type="date"]')).toHaveCount(2);
  await page.getByRole('combobox').first().click();
  await page.getByRole('option',{name:NAMES[0]}).click();
  await page.getByRole('button',{name:t.show,exact:true}).click();
  await expect(page.getByText(t.invalid)).toBeVisible();
  await fits(page);
  await shot(page,info,`audit-dates-${locale}-${theme}`);
  await page.getByRole('radio',{name:t.periodMonth}).click();
  await page.getByRole('button',{name:t.show,exact:true}).click();
  const reviews=page.getByRole('region',{name:t.trust});
  await expect(reviews.locator('li[data-record]')).toHaveCount(3);
  await expect(reviews).toContainText(t.review_recorded);
  await expect(reviews).not.toContainText(uuid(13));
  await expect(page.getByRole('region',{name:t.orders})).toContainText(t.empty);
  await expect(page.getByRole('region',{name:t['service-operations']})).toContainText(t.unavailable);
  expect(listing().get('organization_id')).toBe(uuid(1));
  expect(listing().get('outcome')).toBeNull();
  expect(Date.parse(listing().get('before')!)-Date.parse(listing().get('after')!),'thirty days').toBe(30*86400000);
  await fits(page);
  await shot(page,info,`audit-history-${locale}-${theme}`);
  await shot(page,info,`audit-records-${locale}-${theme}`,false,reviews);
  await reviews.getByRole('button',{name:t.details}).nth(1).click();
  const details=page.getByRole('dialog');
  await expect(details).toContainText(uuid(23));
  await expect(details).toContainText(t.versionAfter);
  const lookup=asked.filter(url=>url.pathname.includes('/operations/')).at(-1)!;
  expect(lookup.pathname.endsWith(uuid(20))).toBe(true);
  expect(lookup.searchParams.get('expected_revision')).toBe('2');
  await shot(page,info,`audit-details-${locale}-${theme}`,false);
  await page.keyboard.press('Escape');
  await page.getByRole('radio',{name:t.outcomeDenied}).click();
  await page.getByRole('button',{name:t.show,exact:true}).click();
  await expect(reviews.locator('li[data-record]')).toHaveCount(1);
  expect(listing().get('outcome')).toBe('denied');
 });
}
