import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import en from '../../../features/inbox/en.json';
import ar from '../../../features/inbox/ar.json';
import prices from '../../../features/pricing/en.json';
import pricesAr from '../../../features/pricing/ar.json';

/*
 * A reservation notice opens its order page, where the person pays, and Buying
 * readiness offers "Pay now" and "Open reservation" for a reservation awaiting
 * payment, both opening the same order page.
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
async function serve(page:Page,{items,extra}:{items:ReturnType<typeof notice>[];extra?:(key:string,address:URL)=>Answer|undefined}){
 const writes:string[]=[];
 await page.clock.setFixedTime(NOW);
 await page.route('**/api/**',async route=>{
  const request=route.request(),address=new URL(request.url()),key=`${request.method()} ${address.pathname}`;
  if(request.method()!=='GET'&&address.pathname.startsWith(inbox))writes.push(key);
  const opened=address.pathname.match(/^\/api\/web\/v1\/communications\/v1\/inbox\/([^/]+)\/destination$/)?.[1];
  const target=items.find(item=>item.id===opened)?.destination;
  const answer:Answer=extra?.(key,address)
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

const ORDER='7c8d9e0f-1a2b-4c3d-8e4f-5a6b7c8d9e0f';
const order={en:{payNow:'Pay now',openReservation:'Open reservation'},ar:{payNow:'ادفع الآن',openReservation:'فتح الحجز'}};
const readiness=(state:string)=>({release:{payment:false,send_offer:false,accept_offer:false},routes:[],reservation:{status:'available',record:{id:ORDER,state,currency:'USD',total_minor:250000,deadline:'2026-11-30T18:00:00Z',revision:1}},quote:{status:'not_selected'},drafts:[]});
const answering=(state:string)=>(key:string)=>key===`GET ${api}/communications/v1/buying/readiness`?{body:readiness(state)}:undefined;

/** Every row holds on the desktop and the phone screen; the suite's phone projects name their own specs, so these set the size themselves. */
const SCREENS=[{width:1440,height:900},{width:390,height:844}] as const;

for(const viewport of SCREENS)for(const {locale,theme} of PREFERENCES)test.describe(`${viewport.width} wide in ${locale} ${theme}`,()=>{
 test.use({viewport});
 const t=locale==='ar'?ar:en,own=order[locale==='ar'?'ar':'en'],p=locale==='ar'?pricesAr:prices;
 for(const kind of ['reservation_ready','payment_required'] as const){
  test(`the ${kind} notice opens the order in ${locale} ${theme}`,async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   const writes=await serve(page,{items:[notice('3d4e5f60-0000-4000-8000-000000000001',kind,`/buying?reservation_id=${ORDER}`)]});
   await page.goto(`/${locale}/inbox`);
   const opened=page.waitForURL(new RegExp(`/${locale}/checkout/${ORDER}$`));
   await card(page,t[kind]).getByRole('button',{name:t.payNow}).click();
   await opened;
   expect(writes,'opening a notice changes nothing').toEqual([]);
  });
 }

 test(`Buying readiness offers Pay now and Open reservation in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,{items:[],extra:answering('awaiting_payment')});
  await page.goto(`/${locale}/buying?reservation_id=${ORDER}`);
  const pay=page.getByRole('link',{name:own.payNow,exact:true});
  await expect(pay).toHaveAttribute('href',`/${locale}/checkout/${ORDER}`);
  await expect(page.getByRole('link',{name:own.openReservation,exact:true})).toHaveAttribute('href',`/${locale}/checkout/${ORDER}`);
  await expect(page.getByRole('button',{name:p.pay,exact:true}),'no dead pay button beside the live link').toHaveCount(0);
  await expect(page.getByText(p.notReleased,{exact:true}),'no release note beside the live link').toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'nothing runs off the side').toBe(true);
  await pay.click();
  await expect(page).toHaveURL(new RegExp(`/${locale}/checkout/${ORDER}$`));
 });

 test(`a reservation past payment offers only Open reservation in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,{items:[],extra:answering('payment_unknown')});
  await page.goto(`/${locale}/buying?reservation_id=${ORDER}`);
  await expect(page.getByRole('link',{name:own.openReservation,exact:true})).toHaveAttribute('href',`/${locale}/checkout/${ORDER}`);
  await expect(page.getByRole('link',{name:own.payNow,exact:true})).toHaveCount(0);
  await expect(page.getByRole('button',{name:p.pay,exact:true}),'past payment the page keeps its release note').toBeDisabled();
  await expect(page.getByText(p.notReleased,{exact:true})).toBeVisible();
 });
});
