import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import {shot} from '../visual/shot';
import {phoneShot} from '../helpers/phone-shot';
import {copy as lifecycle} from '../../../features/listing-lifecycle/copy';
import listingEn from '../../../features/listing-editor/en.json';
import listingAr from '../../../features/listing-editor/ar.json';
import withdrawEn from '../../../features/withdrawal/en.json';
import withdrawAr from '../../../features/withdrawal/ar.json';
import staffEn from '../../../features/moderation/en.json';
import staffAr from '../../../features/moderation/ar.json';

/*
 * The seller and care staff pages: what a signed-out visitor is told, and what a
 * signed-in person sees with records on the page. Every record here is sample data.
 */

const api='/api/web/v1';
const PERSON='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const SHOP='8192a3b4-c5d6-4e7f-8091-a2b3c4d5e6f7';
const LISTING='a3b4c5d6-e7f8-4091-a2b3-c4d5e6f70819';
const OTHER='c5d6e7f8-091a-42b3-84d5-e6f708192a3b';
const session=(role:'private_seller'|'dealer')=>({access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:PERSON,email:'person@example.test',display_name:'Test Person'},
 principal:{actor:{subject_id:PERSON,session_id:'session-1',organization_id:null},roles:[role],permissions:[],organizations:role==='dealer'?[SHOP]:[],
 organization_grants:role==='dealer'?[{organization_id:SHOP,roles:['dealer'],permissions:['business.jobs.write','business.records.read','business.stock.write']}]:[]},access_fingerprint:'fingerprint-1'});
const listing=(id:string,status:'draft'|'published',model:string)=>({id,revision:2,status,seller_type:'private',seller_label:'Test Person',physical_watch_id:OTHER,is_demo:false,is_hidden:false,
 facts:{brand:'Sample',model,reference:'S-100',year:2019,condition:'Good',component_wear:{},location:'Beirut',included:['box'],no_documents:false,modified:false,modifications:[],ownership_confirmed:true,sale_mode:'fixed_price',currency:'USD',price_minor:42000},
 photo_ids:[],cover_id:null,published_at:status==='published'?'2026-11-20T09:00:00Z':null,updated_at:'2026-11-26T09:00:00Z',rules_version:null,fee_snapshot:null});
const stock={items:[listing(LISTING,'published','Field Automatic'),listing(SHOP,'draft','Dive Quartz')],next_cursor:null,counts:{draft:1,publication_pending:0,published:1}};
const answers:Record<string,unknown>={
 [`GET ${api}/catalog/v1/seller/listings`]:stock,
 [`GET ${api}/identity/v2/businesses/mine`]:{items:[{id:SHOP,name:'Sample Watches',kind:'dealer',role:'owner',capabilities:[]}],total:1},
 [`GET ${api}/communications/v1/seller/workspace`]:{listings:{status:'available',data:stock},
  bids:{status:'available',data:{items:[{id:OTHER,listing_id:LISTING,current_minor:45500,currency:'USD',accepted_sequence:4,status:'live',ends_at:'2026-12-01T18:00:00Z'}]}},
  sales:{status:'available',data:{items:[{id:SHOP,watch_id:OTHER,state:'awaiting_payment',revision:1,deadline:'2026-12-01T18:00:00Z'}]}},payout:{status:'unavailable',reason:'not_started'}},
 [`GET ${api}/catalog/v1/me/withdrawals`]:{items:[{id:OTHER,listing_id:LISTING,base_revision:1,state:'succeeded',operation_key:'withdraw-1',reason:'Keeping the watch.',status:'succeeded'}],total:1,page:1,page_size:25},
 [`GET ${api}/service-operations/v1/intake/records`]:{items:[{id:OTHER,order_id:LISTING,state:'awaiting_intake',revision:1}],next_offset:null},
 [`GET ${api}/service-operations/v1/authorized-work/jobs`]:{items:[{id:LISTING,watch_id:OTHER,order_kind:'service_job',payment_state:'paid_held',custody:true,held:false,created_at:'2026-11-26T08:30:00Z'}],next_cursor:null},
 [`GET ${api}/identity/v1/businesses/${SHOP}`]:{id:SHOP,public_name:'Sample Watches'},
};

/** Answers the page's own reads for a signed-in person, or refuses the visitor; anything else is an outage. */
async function serve(page:Page,role:'private_seller'|'dealer'|null){
 await page.clock.setFixedTime(new Date('2026-11-28T10:00:00Z'));
 await page.route('**/api/**',async route=>{
  const request=route.request(),key=`${request.method()} ${new URL(request.url()).pathname}`;
  const refresh=key===`POST ${api}/identity/v1/accounts/refresh`;
  const body=refresh?(role?session(role):undefined):role?answers[key]:undefined;
  const status=body?200:!role?401:503;
  await route.fulfill({status,contentType:'application/json',body:JSON.stringify(body??{error:{code:status===401?'unauthorized':'unavailable',request_id:'finding-test'}})});
 });
}
const fits=(page:Page)=>page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1);
/** The page title is whole and no header button lies over it. */
const titleClear=(page:Page)=>page.evaluate(()=>{
 const title=document.querySelector<HTMLElement>('.hx-title')!,t=title.getBoundingClientRect(),a=document.querySelector('.hx-actions')?.getBoundingClientRect();
 return title.scrollWidth<=title.clientWidth+1&&(!a||!a.width||t.right<=a.left+1||a.right<=t.left+1||t.bottom<=a.top+1||a.bottom<=t.top+1);
});

for(const {locale,theme} of PREFERENCES){
 const listings=locale==='ar'?listingAr:listingEn,withdraw=locale==='ar'?withdrawAr:withdrawEn,staff=locale==='ar'?staffAr:staffEn;
 const name=(page:string)=>`desk-${page}-${locale}-${theme}`;

 test(`a signed-out visitor to the seller workspace is only asked to sign in, in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,null);
  await page.goto(`/${locale}/seller/dashboard`);
  const main=page.locator('main');
  await expect(main.getByText(listings.dashboardSignIn,{exact:true})).toBeVisible();
  await expect(main.getByRole('link',{name:listings.signIn})).toHaveAttribute('href',`/${locale}/account?next=%2Fseller%2Fdashboard`);
  await expect(main.getByText(listings.unavailable,{exact:true})).toHaveCount(0);
  expect(await fits(page),'nothing runs off the side').toBe(true);
  await shot(page,name('workspace-visitor'),{fullPage:true});
 });

 test(`a signed-out visitor to the listings is only asked to sign in, in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,null);
  await page.goto(`/${locale}/seller/listings`);
  const main=page.locator('main');
  await expect(main.getByText(listings.listingsSignIn,{exact:true})).toBeVisible();
  await expect(main.getByRole('link',{name:listings.signIn})).toHaveAttribute('href',`/${locale}/account?next=%2Fseller%2Flistings`);
  await expect(page.getByRole('button',{name:listings.newListing})).toHaveCount(0);
  expect(await titleClear(page),'the title can be read').toBe(true);
  expect(await fits(page),'nothing runs off the side').toBe(true);
  await shot(page,name('listings-visitor'),{fullPage:true});
 });

 for(const [id,path,role,heading,seen] of [
  ['lifecycle','/seller/lifecycle','private_seller',lifecycle[locale as 'en'|'ar'].title,'Dive Quartz'],
  ['listings','/seller/listings','private_seller',listings.title,'Dive Quartz'],
  ['workspace','/seller/dashboard','private_seller',listings.dashboard,'Dive Quartz'],
  ['withdrawals','/seller/withdrawals','private_seller',withdraw.title,'Field Automatic'],
  ['intake','/business-intake','dealer',staff.intake,staff.awaiting_intake],
 ] as const){
  test(`${id} shows its records in ${locale} ${theme}`,async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   await serve(page,role);
   await page.goto(`/${locale}${path}`);
   const main=page.locator('main');
   if(id==='lifecycle'){const t=lifecycle[locale as 'en'|'ar'];for(const line of [t.coming,t.renewal])await expect(main.getByText(line,{exact:true})).toBeVisible();}
   await expect(page.getByRole('heading',{name:heading}).first()).toBeVisible();
   await expect(main.getByText(seen).first()).toBeVisible();
   if(id==='listings')expect(await titleClear(page),'the title can be read').toBe(true);
   if(id==='intake'){
    await expect(main.getByText('Sample Watches').first()).toBeVisible();
    await expect(main.getByText('finding-test')).toHaveCount(0);
   }
   expect(await fits(page),'nothing runs off the side').toBe(true);
   await shot(page,name(id),{fullPage:true});
   await phoneShot(page,name(id));
  });
 }
}
