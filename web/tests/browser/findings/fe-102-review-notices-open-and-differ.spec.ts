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
/** Signs the buyer in and answers the inbox's own reads; each notice's destination answers a read with its url;
 * anything else is an outage. Returns every request that would change something in the inbox. */
async function serve(page:Page,{items,extra}:{items:ReturnType<typeof notice>[];extra?:(key:string)=>Answer|undefined|Promise<Answer|undefined>}){
 const writes:string[]=[];
 await page.clock.setFixedTime(NOW);
 await page.route('**/api/**',async route=>{
  const request=route.request(),address=new URL(request.url()),key=`${request.method()} ${address.pathname}`;
  if(request.method()!=='GET'&&address.pathname.startsWith(inbox))writes.push(key);
  const opened=address.pathname.match(/^\/api\/web\/v1\/communications\/v1\/inbox\/([^/]+)\/destination$/)?.[1];
  const target=items.find(item=>item.id===opened)?.destination;
  const answer:Answer=(await extra?.(key))
   ??(key===`POST ${api}/identity/v1/accounts/refresh`?{body:session}
   :key===`GET ${inbox}`?{body:{items,unread_count:items.length,total_count:items.length,next_cursor:null}}
   :key===`GET ${inbox}/preferences`?{body:{optional_enabled:true,revision:1}}
   :request.method()==='GET'&&target?{body:{url:target}}
   :outage);
  await route.fulfill({status:answer.status??200,contentType:'application/json',body:JSON.stringify(answer.body)});
 });
 return writes;
}
/** The notice whose heading is the given title. */
const card=(page:Page,title:string)=>page.locator('article').filter({has:page.getByRole('heading',{level:2,name:title,exact:true})});

const SELLER='2c3d4e5f-0000-4000-8000-000000000001',OPERATIONS='2c3d4e5f-0000-4000-8000-000000000002';
const refusal={status:503,body:{error:{code:'destination_unavailable',request_id:'inbox-test'}}};

/** Every row holds on the desktop and the phone screen; the suite's phone projects name their own specs, so these set the size themselves. */
const SCREENS=[{width:1440,height:900},{width:390,height:844}] as const;

for(const viewport of SCREENS)for(const {locale,theme} of PREFERENCES)test.describe(`${viewport.width} wide in ${locale} ${theme}`,()=>{
 test.use({viewport});
 const t=locale==='ar'?ar:en;
 for(const [id,path] of [[SELLER,'/seller/verification'],[OPERATIONS,'/operations/verification']] as const){
  test(`a review notice opens ${path} in ${locale} ${theme}`,async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   const writes=await serve(page,{items:[notice(id,'case_update',path)]});
   await page.goto(`/${locale}/inbox`);
   const row=card(page,t.case_update);
   await expect(row).toHaveCount(1);
   const opened=page.waitForURL(new RegExp(`/${locale}${path}$`));
   await row.getByRole('button',{name:t.openRecord}).click();
   await opened;
   expect(writes,'opening a notice changes nothing').toEqual([]);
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
 test(`a page that cannot open right now says so on its notice and blocks nothing in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  let down=true;
  const writes=await serve(page,{items:[notice(SELLER,'case_update','/seller/verification')],extra:key=>down&&key===`GET ${inbox}/${SELLER}/destination`?refusal:undefined});
  await page.goto(`/${locale}/inbox`);
  const row=card(page,t.case_update),open=row.getByRole('button',{name:t.openRecord});
  await open.click();
  await expect(row.getByText(t.openFailed,{exact:true})).toBeVisible();
  await expect(page.getByText(t.actionUncertainBody,{exact:true})).toHaveCount(0);
  for(const control of [open,row.getByRole('button',{name:t.markRead}),row.getByRole('button',{name:t.clearNotice}),page.getByRole('switch',{name:t.optionalNotices}),page.getByRole('button',{name:t.refreshInbox})])await expect(control).toBeEnabled();
  down=false;
  const opened=page.waitForURL(new RegExp(`/${locale}/seller/verification$`));
  await open.click();
  await opened;
  expect(writes,'opening a notice changes nothing').toEqual([]);
 });
 test(`only the notice pressed last moves the page in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  let release=()=>{};
  const held=new Promise<void>(resolve=>{release=resolve;});
  await serve(page,{
   items:[notice(SELLER,'case_update','/seller/verification'),notice(OPERATIONS,'bid_accepted','/watches/2b3c4d5e-6f70-4a81-9b2c-3d4e5f6a7b8c')],
   extra:async key=>{
    if(key===`GET ${inbox}/${OPERATIONS}/destination`)return refusal;
    if(key!==`GET ${inbox}/${SELLER}/destination`)return undefined;
    await held;
    return {body:{url:'/seller/verification'}};
   },
  });
  await page.goto(`/${locale}/inbox`);
  const first=card(page,t.case_update).getByRole('button',{name:t.openRecord}),second=card(page,t.bid_accepted);
  await first.click();
  await expect(first).toHaveAttribute('aria-busy','true');
  await second.getByRole('button',{name:t.openWatch}).click();
  await expect(second.getByText(t.openFailed,{exact:true})).toBeVisible();
  const moved=page.waitForURL(new RegExp(`/${locale}/seller/verification$`),{timeout:3000});
  release();
  await expect(moved,'the earlier answer arrives late and moves nothing').rejects.toThrow();
  await expect(first).toBeEnabled();
  await expect(page).toHaveURL(new RegExp(`/${locale}/inbox$`));
 });
});
