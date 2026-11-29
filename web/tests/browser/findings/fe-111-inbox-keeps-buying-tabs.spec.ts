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
const notice=(id:string,kind:string,destination:string|null)=>({id,kind,resource_id:`raw-reference-${id}`,resource_revision:3,event_time:'2026-11-28T09:00:00Z',read_at:null,cleared_at:null,revision:1,required:kind!=='quote_ready',sample:false,destination});
const outage={status:503,body:{error:{code:'unavailable',request_id:'inbox-test'}}};
type Answer={status?:number;body:unknown};
/** Signs the buyer in and answers the inbox's own reads; each notice's destination answers its url; anything else is an outage. */
async function serve(page:Page,{items,extra}:{items:ReturnType<typeof notice>[];extra?:(key:string,address:URL)=>Answer|undefined}){
 await page.clock.setFixedTime(NOW);
 await page.route('**/api/**',async route=>{
  const request=route.request(),address=new URL(request.url()),key=`${request.method()} ${address.pathname}`;
  const opened=address.pathname.match(/^\/api\/web\/v1\/communications\/v1\/inbox\/([^/]+)\/destination$/)?.[1];
  const target=items.find(item=>item.id===opened)?.destination;
  const answer:Answer=extra?.(key,address)
   ??(key===`POST ${api}/identity/v1/accounts/refresh`?{body:session}
   :key===`GET ${inbox}`?{body:{items,unread_count:items.length,total_count:items.length,next_cursor:null}}
   :key===`GET ${inbox}/preferences`?{body:{optional_enabled:true,revision:1}}
   :opened&&target?{body:{url:target}}
   :outage);
  await route.fulfill({status:answer.status??200,contentType:'application/json',body:JSON.stringify(answer.body)});
 });
}

const tabs=(page:Page)=>page.locator('.hx-navrow a').evaluateAll(links=>links.map(link=>[link.textContent?.trim()??'',link.getAttribute('href'),link.getAttribute('aria-current')]));

for(const {locale,theme} of PREFERENCES){
 const p=locale==='ar'?pricesAr:prices;
 test(`keeps the buying desk tabs in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,{items:[]});
  await page.goto(`/${locale}/inbox`);
  await expect(page.getByRole('link',{name:p.inbox})).toHaveAttribute('aria-current','page');
  expect(await tabs(page)).toEqual([[p.allQuotes,`/${locale}/prices`,null],[p.inbox,`/${locale}/inbox`,'page'],[p.buying,`/${locale}/buying`,null]]);
  await page.getByRole('link',{name:p.buying}).click();
  await expect(page).toHaveURL(new RegExp(`/${locale}/buying$`));
  expect(await tabs(page),'Buying readiness draws the same three tabs').toEqual([[p.allQuotes,`/${locale}/prices`,null],[p.inbox,`/${locale}/inbox`,null],[p.buying,`/${locale}/buying`,'page']]);
 });
}
