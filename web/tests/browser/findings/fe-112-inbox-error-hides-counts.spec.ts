import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import en from '../../../features/inbox/en.json';
import ar from '../../../features/inbox/ar.json';

/*
 * When the inbox cannot load, only the message and "Try again" show: no counts,
 * no paging and no setting. Trying again loads the inbox in place.
 */

const NOW=new Date('2026-11-28T10:00:00Z');
const api='/api/web/v1',inbox=`${api}/communications/v1/inbox`;
const BUYER='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer','private_seller'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const notice=(id:string,kind:string,destination:string|null)=>({id,kind,resource_id:`raw-reference-${id}`,resource_revision:3,event_time:'2026-11-28T09:00:00Z',read_at:null,cleared_at:null,revision:1,required:kind!=='quote_ready',sample:false,destination});
const outage={status:503,body:{error:{code:'unavailable',request_id:'inbox-test'}}};
type Answer={status?:number;body:unknown};
/** Signs the buyer in and answers the inbox's own reads; anything else is an outage. */
async function serve(page:Page,{items,extra}:{items:ReturnType<typeof notice>[];extra?:(key:string,address:URL)=>Answer|undefined}){
 await page.clock.setFixedTime(NOW);
 await page.route('**/api/**',async route=>{
  const request=route.request(),address=new URL(request.url()),key=`${request.method()} ${address.pathname}`;
  const answer:Answer=extra?.(key,address)
   ??(key===`POST ${api}/identity/v1/accounts/refresh`?{body:session}
   :key===`GET ${inbox}`?{body:{items,unread_count:items.length,total_count:items.length,next_cursor:null}}
   :key===`GET ${inbox}/preferences`?{body:{optional_enabled:true,revision:1}}
   :outage);
  await route.fulfill({status:answer.status??200,contentType:'application/json',body:JSON.stringify(answer.body)});
 });
}
/** The notice whose heading is the given title. */
const card=(page:Page,title:string)=>page.locator('article').filter({has:page.getByRole('heading',{level:2,name:title,exact:true})});

/** Every row holds on the desktop and the phone screen; the suite's phone projects name their own specs, so these set the size themselves. */
const SCREENS=[{width:1440,height:900},{width:390,height:844}] as const;

for(const viewport of SCREENS)for(const {locale,theme} of PREFERENCES)test.describe(`${viewport.width} wide in ${locale} ${theme}`,()=>{
 test.use({viewport});
 const t=locale==='ar'?ar:en;
 test(`shows only the message and Try again while the inbox cannot load in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  let down=true;
  await serve(page,{items:[notice('5f607182-0000-4000-8000-000000000001','outbid','/watches/2b3c4d5e-6f70-4a81-9b2c-3d4e5f6a7b8c')],extra:key=>down&&key===`GET ${inbox}`?outage:undefined});
  await page.goto(`/${locale}/inbox`);
  const main=page.getByRole('main');
  const alert=main.getByRole('alert');
  await expect(alert.getByRole('heading',{name:t.unavailable})).toBeVisible();
  await expect(alert.getByText(t.unavailableBody,{exact:true})).toBeVisible();
  await expect(main.getByText(t.total,{exact:false}),'no dash counts').toHaveCount(0);
  for(const label of [t.previousPage,t.loadMore,t.refreshInbox])await expect(main.getByRole('button',{name:label}),`no ${label}`).toHaveCount(0);
  await expect(main.getByRole('switch'),'no setting while the inbox cannot load').toHaveCount(0);
  await expect(main.getByRole('button'),'Try again is the only control').toHaveCount(1);
  down=false;
  await main.getByRole('button',{name:t.retry}).click();
  await expect(card(page,t.outbid)).toHaveCount(1);
  await expect(main.getByText(t.total,{exact:false})).toBeVisible();
  await expect(main.getByRole('alert')).toHaveCount(0);
 });
});
