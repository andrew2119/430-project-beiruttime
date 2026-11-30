import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,localePath,PREFERENCES} from '../fixtures/worst-case';
import {openAtRest} from '../visual/at-rest';
import {copy} from '../../../features/seller-profile/copy';
import en from '../../../features/discovery/en.json';
import ar from '../../../features/discovery/ar.json';

/*
 * Staff see a small "Trust & safety" strip on a watch page and on a seller page
 * when that listing or seller has open cases, linking to the first one. Decided
 * cases and cases about something else do not count, and a guest never sees
 * the strip.
 */

const API='/api/web/v1';
const WATCHES=`${API}/catalog/v1/discovery/watches`;
const ID='7c1e2d3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
const SELLER='5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e';
const STAFF='1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:STAFF,email:'staff@example.test',display_name:'Trust Staff'},principal:{actor:{subject_id:STAFF,session_id:'session-1',organization_id:null},roles:['operator'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const seller={id:SELLER,city:'Beirut',display_name:'Hamra Watch House',kind:'dealer',completed_sales:12,joined_at:'2025-01-01T00:00:00Z',review_distribution:null};
const watch={id:ID,revision:3,title:'Omega Speedmaster Professional',brand:'Omega',model:'Speedmaster Professional',location:'Beirut',price:{amount:'4250.00',currency:'USD'},sale_mode:'fixed',sale_state:'available',thumbnail:null,published_at:'2026-11-01T00:00:00Z',ends_at:null,demo:false,history_next_cursor:null,history_revision:1,history:[],no_documents:false,reference:null,year:null,component_wear:{},description:'',condition:'Excellent',included_items:[],modified:false,modified_parts:[],photos:[],media_state:'available',seller,assurance:{kind:'private_inspection',status:'passed'}};
const item=(id:string,target_kind:string,target_id:string,status:string)=>({id,target_kind,target_id,category:'counterfeit',status,revision:1,assigned_to:null,created_at:'2026-11-20T10:00:00Z'});
const cases={items:[
 item('case-listing-open','listing',ID,'open'),
 item('case-listing-decided','listing',ID,'decided'),
 item('case-other-listing','listing','0f4a5b6c-7d8e-4f9a-8b1c-2d3e4f5a6b7c','open'),
 item('case-seller-assigned','user',SELLER,'assigned'),
],next_offset:null};
const profile=(url:URL)=>({schema_version:'public-profile.v1',subject_id:SELLER,operation_id:url.searchParams.get('operation_id'),revision:4,state:'ready',
 identity:{name:'Hamra Watch House',city:'Beirut',kind:'dealer',verification:'dealer_business_verified',logo:null,banner:null,member_since:'2025-01-01T00:00:00Z'},
 sales:{state:'ready',released_count:12},reviews:{state:'ready',distribution:[0,0,1,2,9]},
 listings:{state:'ready',page:Number(url.searchParams.get('page')??'1'),page_size:20,total:1,items:[{id:ID,title:watch.title}]}});

/** Answers the watch, the seller, the case queue and the session: signed in as staff, or a signed-out guest. */
async function serve(page:Page,staff:boolean){
 await page.route('**/api/**',async route=>{
  const request=route.request(),url=new URL(request.url()),path=url.pathname;
  const reply=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(request.method()==='POST'&&path===`${API}/identity/v1/accounts/refresh`)return staff?reply(session):reply({error:{code:'unauthenticated',request_id:'case-strip'}},401);
  if(path===`${WATCHES}/${ID}`)return reply(watch);
  if(path===WATCHES)return reply({items:[],next_cursor:null,server_time:'2026-11-29T10:00:00Z'});
  if(path===`${API}/identity/v1/public-profiles/${SELLER}`)return reply(profile(url));
  if(path===`${API}/trust/v1/moderation/cases`)return staff?reply(cases):reply({error:{code:'forbidden',request_id:'case-strip'}},403);
  return reply({error:{code:'unavailable',request_id:'case-strip'}},404);
 });
}

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en,s=copy[locale];
 test.describe(`staff case strip in ${locale} ${theme}`,()=>{
  test.beforeEach(async({context,baseURL})=>{await chooseTheme(context,baseURL!,theme);});

  test('shows staff the open case on a watch and links to it',async({page})=>{
   await serve(page,true);
   await openAtRest(page,localePath(locale,`/watches/${ID}`));
   const strip=page.getByRole('link',{name:t.caseStripOne});
   await expect(strip).toBeVisible();
   await expect(strip).toHaveAttribute('href',`/${locale}/operations/moderation?case=case-listing-open`);
   await expect(page.locator('.discovery-case-strip')).toHaveCount(1);
  });

  test('shows staff the open case on a seller page and links to it',async({page})=>{
   await serve(page,true);
   await openAtRest(page,localePath(locale,`/sellers/${SELLER}`));
   const strip=page.getByRole('link',{name:s.caseStripOne});
   await expect(strip).toBeVisible();
   await expect(strip).toHaveAttribute('href',`/${locale}/operations/moderation?case=case-seller-assigned`);
  });

  test('never shows a guest the strip',async({page})=>{
   await serve(page,false);
   await openAtRest(page,localePath(locale,`/watches/${ID}`));
   await expect(page.getByRole('heading',{level:1,name:watch.title})).toBeVisible();
   await expect(page.locator('.discovery-case-strip')).toHaveCount(0);
   await openAtRest(page,localePath(locale,`/sellers/${SELLER}`));
   await expect(page.getByRole('heading',{name:'Hamra Watch House',exact:true})).toBeVisible();
   await expect(page.locator('.discovery-case-strip')).toHaveCount(0);
  });
 });
}
