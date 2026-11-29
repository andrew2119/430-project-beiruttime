import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import en from '../../../features/inbox/en.json';
import ar from '../../../features/inbox/ar.json';

/*
 * Each inbox notice says what happened and offers the one action that follows
 * it ("Bid again", "Pay now", "Open fee preview"), first in its row; the raw
 * record reference never shows. The watch name and amount in each title wait on
 * the server sending them on the notice, so this checks today's titles.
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
async function serve(page:Page,{items}:{items:ReturnType<typeof notice>[]}){
 const writes:string[]=[];
 await page.clock.setFixedTime(NOW);
 await page.route('**/api/**',async route=>{
  const request=route.request(),address=new URL(request.url()),key=`${request.method()} ${address.pathname}`;
  if(request.method()!=='GET'&&address.pathname.startsWith(inbox))writes.push(key);
  const opened=address.pathname.match(/^\/api\/web\/v1\/communications\/v1\/inbox\/([^/]+)\/destination$/)?.[1];
  const target=items.find(item=>item.id===opened)?.destination;
  const answer:Answer=key===`POST ${api}/identity/v1/accounts/refresh`?{body:session}
   :key===`GET ${inbox}`?{body:{items,unread_count:items.length,total_count:items.length,next_cursor:null}}
   :key===`GET ${inbox}/preferences`?{body:{optional_enabled:true,revision:1}}
   :request.method()==='GET'&&target?{body:{url:target}}
   :outage;
  await route.fulfill({status:answer.status??200,contentType:'application/json',body:JSON.stringify(answer.body)});
 });
 return writes;
}
/** The notice whose heading is the given title. */
const card=(page:Page,title:string)=>page.locator('article').filter({has:page.getByRole('heading',{level:2,name:title,exact:true})});

const ids={outbid:'1a2b3c4d-0000-4000-8000-000000000001',payment:'1a2b3c4d-0000-4000-8000-000000000002',quote:'1a2b3c4d-0000-4000-8000-000000000003',accepted:'1a2b3c4d-0000-4000-8000-000000000004'};
const items=[
 notice(ids.outbid,'outbid','/watches/2b3c4d5e-6f70-4a81-9b2c-3d4e5f6a7b8c'),
 notice(ids.payment,'payment_required','/buying?reservation_id=7c8d9e0f-1a2b-4c3d-8e4f-5a6b7c8d9e0f'),
 notice(ids.quote,'quote_ready','/prices?quote_id=8d9e0f1a-2b3c-4d4e-9f5a-6b7c8d9e0f1a'),
 notice(ids.accepted,'bid_accepted','/watches/2b3c4d5e-6f70-4a81-9b2c-3d4e5f6a7b8c'),
];

/** Every row holds on the desktop and the phone screen; the suite's phone projects name their own specs, so these set the size themselves. */
const SCREENS=[{width:1440,height:900},{width:390,height:844}] as const;

for(const viewport of SCREENS)for(const {locale,theme} of PREFERENCES)test.describe(`${viewport.width} wide in ${locale} ${theme}`,()=>{
 test.use({viewport});
 const t=locale==='ar'?ar:en;
 test(`names what happened with one direct action and no raw reference in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,{items});
  await page.goto(`/${locale}/inbox`);
  for(const [title,action] of [[t.outbid,t.bidAgain],[t.payment_required,t.payNow],[t.quote_ready,t.openFeePreview],[t.bid_accepted,t.openWatch]]){
   const row=card(page,title);
   await expect(row,`${title} shows once`).toHaveCount(1);
   const buttons=row.getByRole('button');
   await expect(buttons.first(),'the direct action comes first').toHaveText(action);
   await expect(row).toHaveAttribute('aria-labelledby',/^notice-/);
  }
  await expect(page.getByText('raw-reference-',{exact:false}),'the raw record reference stays hidden').toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'nothing runs off the side').toBe(true);
 });

 test(`opens the page a notice is about in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const writes=await serve(page,{items});
  await page.goto(`/${locale}/inbox`);
  const opened=page.waitForURL(new RegExp(`/${locale}/watches/2b3c4d5e-6f70-4a81-9b2c-3d4e5f6a7b8c$`));
  await card(page,t.outbid).getByRole('button',{name:t.bidAgain}).click();
  await opened;
  expect(writes,'opening a notice changes nothing').toEqual([]);
 });
});
