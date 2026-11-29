import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import prices from '../../../features/pricing/en.json';
import pricesAr from '../../../features/pricing/ar.json';

/*
 * The inbox keeps the buying desk's three tabs it is opened from (Fee previews,
 * Private inbox, Buying readiness), with Private inbox marked as the current
 * page. The shared wall above them for guests waits on the pricing slice.
 */

const NOW=new Date('2026-11-28T10:00:00Z');
const api='/api/web/v1',inbox=`${api}/communications/v1/inbox`;
const BUYER='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer','private_seller'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const outage={status:503,body:{error:{code:'unavailable',request_id:'inbox-test'}}};
type Answer={status?:number;body:unknown};
/** Signs the buyer in and answers an empty inbox's own reads; anything else is an outage. */
async function serve(page:Page){
 await page.clock.setFixedTime(NOW);
 await page.route('**/api/**',async route=>{
  const request=route.request(),key=`${request.method()} ${new URL(request.url()).pathname}`;
  const answer:Answer=key===`POST ${api}/identity/v1/accounts/refresh`?{body:session}
   :key===`GET ${inbox}`?{body:{items:[],unread_count:0,total_count:0,next_cursor:null}}
   :key===`GET ${inbox}/preferences`?{body:{optional_enabled:true,revision:1}}
   :outage;
  await route.fulfill({status:answer.status??200,contentType:'application/json',body:JSON.stringify(answer.body)});
 });
}

const tabs=(page:Page)=>page.locator('.hx-navrow a').evaluateAll(links=>links.map(link=>[link.textContent?.trim()??'',link.getAttribute('href'),link.getAttribute('aria-current')]));

/** Every row holds on the desktop and the phone screen; the suite's phone projects name their own specs, so these set the size themselves. */
const SCREENS=[{width:1440,height:900},{width:390,height:844}] as const;

for(const viewport of SCREENS)for(const {locale,theme} of PREFERENCES)test.describe(`${viewport.width} wide in ${locale} ${theme}`,()=>{
 test.use({viewport});
 const p=locale==='ar'?pricesAr:prices;
 test(`keeps the buying desk tabs in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page);
  await page.goto(`/${locale}/inbox`);
  await expect(page).toHaveTitle(locale==='ar'?'الصندوق الخاص · بيروت تايم':'Private inbox · Beirut Time');
  const header=page.locator('.hx-navrow');
  await expect(header.getByRole('link',{name:p.inbox})).toHaveAttribute('aria-current','page');
  expect(await tabs(page)).toEqual([[p.allQuotes,`/${locale}/prices`,null],[p.inbox,`/${locale}/inbox`,'page'],[p.buying,`/${locale}/buying`,null]]);
  await header.getByRole('link',{name:p.buying}).click();
  await expect(page).toHaveURL(new RegExp(`/${locale}/buying$`));
  // The address can change while the next page is still loading, so wait for its tabs.
  await expect.poll(()=>tabs(page),'Buying readiness draws the same three tabs').toEqual([[p.allQuotes,`/${locale}/prices`,null],[p.inbox,`/${locale}/inbox`,null],[p.buying,`/${locale}/buying`,'page']]);
 });
});
