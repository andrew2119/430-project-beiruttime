import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import en from '../../../features/inbox/en.json';
import ar from '../../../features/inbox/ar.json';

/*
 * The inbox switch has one meaning in English and Arabic: fee preview notices,
 * the only notices it turns off, and its hint says the rest always arrive.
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

const words={en:{label:'Fee preview notices',title:'Your fee preview is ready'},ar:{label:'إشعارات معاينة الرسوم',title:'معاينة الرسوم جاهزة'}};

/** Every row holds on the desktop and the phone screen; the suite's phone projects name their own specs, so these set the size themselves. */
const SCREENS=[{width:1440,height:900},{width:390,height:844}] as const;

for(const viewport of SCREENS)for(const {locale,theme} of PREFERENCES)test.describe(`${viewport.width} wide in ${locale} ${theme}`,()=>{
 test.use({viewport});
 const t=locale==='ar'?ar:en,w=words[locale==='ar'?'ar':'en'];
 test(`the switch names the notices it controls in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,{items:[notice('60718293-0000-4000-8000-000000000001','quote_ready','/prices?quote_id=8d9e0f1a-2b3c-4d4e-9f5a-6b7c8d9e0f1a')]});
  await page.goto(`/${locale}/inbox`);
  const toggle=page.getByRole('switch',{name:w.label});
  await expect(toggle).toBeVisible();
  await expect(toggle).toBeChecked();
  await expect(page.getByText(t.preferencesInfo,{exact:true})).toBeVisible();
  const row=card(page,w.title);
  await expect(row,'the notice it controls reads the same words').toHaveCount(1);
  await expect(row.getByText(t.optional,{exact:true})).toBeVisible();
 });

 test(`holds the switch when the setting stops loading after it loaded in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  let down=false;
  await serve(page,{items:[],extra:key=>down&&key===`GET ${inbox}/preferences`?outage:undefined});
  await page.goto(`/${locale}/inbox`);
  const toggle=page.getByRole('switch',{name:w.label}),refresh=page.getByRole('button',{name:t.refreshInbox});
  await expect(toggle).toBeEnabled();
  down=true;
  await refresh.click();
  await expect(page.getByText(t.preferencesUnavailable,{exact:true})).toBeVisible();
  await expect(toggle).toBeDisabled();
  down=false;
  await refresh.click();
  await expect(toggle).toBeEnabled();
  await expect(page.getByText(t.preferencesInfo,{exact:true})).toBeVisible();
 });

 test(`says when the setting cannot load in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,{items:[],extra:key=>key===`GET ${inbox}/preferences`?outage:undefined});
  await page.goto(`/${locale}/inbox`);
  await expect(page.getByRole('switch',{name:w.label})).toBeDisabled();
  await expect(page.getByText(t.preferencesUnavailable,{exact:true})).toBeVisible();
 });
});
