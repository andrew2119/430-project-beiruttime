import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import en from '../../../features/inbox/en.json';
import ar from '../../../features/inbox/ar.json';

/*
 * Review notices open their seller or operations page instead of failing.
 * Event titles and one row per record wait on the server sending them, so this
 * checks that each review destination opens.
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
/** The notice whose heading is the given title. */
const card=(page:Page,title:string)=>page.locator('article').filter({has:page.getByRole('heading',{level:2,name:title,exact:true})});

const SELLER='2c3d4e5f-0000-4000-8000-000000000001',OPERATIONS='2c3d4e5f-0000-4000-8000-000000000002';

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en;
 for(const [id,path] of [[SELLER,'/seller/verification'],[OPERATIONS,'/operations/verification']] as const){
  test(`a review notice opens ${path} in ${locale} ${theme}`,async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   await serve(page,{items:[notice(id,'case_update',path)]});
   await page.goto(`/${locale}/inbox`);
   const row=card(page,t.case_update);
   await expect(row).toHaveCount(1);
   const opened=page.waitForURL(new RegExp(`/${locale}${path}$`));
   await row.getByRole('button',{name:t.openRecord}).click();
   await opened;
  });
 }
 test(`a destination the web does not serve stays on the inbox and blocks nothing in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,{items:[notice(SELLER,'case_update','/elsewhere/record')]});
  await page.goto(`/${locale}/inbox`);
  const row=card(page,t.case_update);
  await row.getByRole('button',{name:t.openRecord}).click();
  await expect(row.getByText(t.linkUnavailable,{exact:true})).toBeVisible();
  await expect(row.getByRole('button',{name:t.openRecord})).toHaveCount(0);
  await expect(page.getByText(t.actionUncertainBody,{exact:true})).toHaveCount(0);
  await expect(row.getByRole('button',{name:t.clearNotice})).toBeEnabled();
  await expect(page).toHaveURL(new RegExp(`/${locale}/inbox$`));
 });
}
