import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import en from '../../../features/auction-management/en.json';
import ar from '../../../features/auction-management/ar.json';

/*
 * The published rules of an auction read in plain words: when it started or
 * starts and when it ends or ended, on the Beirut clock and saying so, with no
 * server time and no machine timestamps, and each bid step as a labelled row.
 */

const NOW=new Date('2026-11-28T10:00:00Z');
const api='/api/web/v1';
const BUYER='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const WATCH='7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',AUCTION='8b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e';
const PHOTO=`${api}/catalog/v1/listings/${WATCH}/photos/front/detail`;
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==','base64');
const watch={id:WATCH,revision:1,title:'Omega Speedmaster Professional Moonwatch',brand:'Omega',model:'Speedmaster',location:'Beirut',price:{amount:'200.00',currency:'USD'},sale_mode:'auction',sale_state:'available',thumbnail:null,published_at:'2026-11-01T00:00:00Z',ends_at:'2026-11-30T18:00:00Z',demo:false,description:'',condition:'Very good',included_items:[],modified:false,modified_parts:[],photos:[{id:'front',url:PHOTO,alt:'Front of the watch'}],media_state:'available',seller:{display_name:'Test Seller',kind:'private',completed_sales:null,joined_at:null},assurance:{kind:'private_inspection',status:'unavailable'},history:null};
const CASES=[
 {name:'a running',status:'live',snapshotStatus:'open',line:'started',starts:'2026-11-27T10:00:00Z',ends:'2026-11-30T18:00:00Z',english:/Nov 27.*12:00.*Nov 30.*8:00/},
 {name:'a scheduled',status:'scheduled',snapshotStatus:'scheduled',line:'starting',starts:'2026-11-30T10:00:00Z',ends:'2026-12-02T18:00:00Z',english:/Nov 30.*12:00.*Dec 2.*8:00/},
 // The real watch page drops its action blocks on its next refresh after the end; this is the panel until then.
 {name:'an ended',status:'ended',snapshotStatus:'ended',line:'finished',starts:'2026-11-27T10:00:00Z',ends:'2026-11-28T08:00:00Z',english:/Nov 27.*12:00.*Nov 28.*10:00/},
] as const;

/** Answers the watch page's own requests for one auction; anything else is an outage. */
async function serve(page:Page,{status,snapshotStatus,starts,ends}:(typeof CASES)[number]){
 const lot={id:AUCTION,listing_id:WATCH,currency:'USD',opening_minor:20000,current_minor:20000,next_minimum_minor:21000,increment_bands:[{from_minor:0,step_minor:1000},{from_minor:100000,step_minor:2500}],starts_at:starts,ends_at:ends,server_time:NOW.toISOString(),revision:1,accepted_sequence:0,rules_version:'fixed-end.v2',extension_policy:'never',high_value_minor:1000000,reserve_set:false,leader:null,status,mode:'bidding'};
 const snapshot={auction_id:AUCTION,listing_id:WATCH,revision:1,last_sequence:0,current_price:{amount:'0.00',currency:'USD'},opening_price:{amount:'200.00',currency:'USD'},server_time:NOW.toISOString(),starts_at:starts,ends_at:ends,end_version:1,status:snapshotStatus,bids:[],history_truncated:false};
 await page.clock.setFixedTime(NOW);
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
  const json=(body:unknown,code=200)=>route.fulfill({status:code,contentType:'application/json',body:JSON.stringify(body)});
  if(path===PHOTO)return route.fulfill({contentType:'image/png',body:PNG});
  if(key===`POST ${api}/identity/v1/accounts/refresh`)return json(session);
  if(key===`GET ${api}/catalog/v1/discovery/watches/${WATCH}`)return json(watch);
  if(key===`GET ${api}/catalog/v1/discovery/watches/${WATCH}/auction`)return json({state:'available',snapshot});
  if(key===`GET ${api}/catalog/v1/discovery/watches`)return json({items:[],next_cursor:null,server_time:NOW.toISOString()});
  if(key===`GET ${api}/auction/v2/auctions`||key===`GET ${api}/auction/v1/auctions`)return json({items:[lot]});
  if(key===`GET ${api}/auction/v1/my-bids`)return json({items:[],next_cursor:null});
  if(key===`GET ${api}/auction/v2/auctions/${AUCTION}/my-prebid`)return json({operation:null});
  return json({error:{code:'unavailable',request_id:'rules-test'}},503);
 });
}
/** The prices these pages write, as a buyer reads them in each language. */
const PRICE={
 en:{'0':'0.00 USD','10':'10.00 USD','25':'25.00 USD','1000':'1,000.00 USD'},
 ar:{'0':'٠٫٠٠ USD','10':'١٠٫٠٠ USD','25':'٢٥٫٠٠ USD','1000':'١٬٠٠٠٫٠٠ USD'},
} as const;
/** A date and time on the Beirut clock, as the browser writes it. */
const beirut=(page:Page,locale:string,value:string)=>page.evaluate(({locale,value})=>new Intl.DateTimeFormat(locale==='ar'?'ar-LB':'en-US',{timeZone:'Asia/Beirut',calendar:'gregory',numberingSystem:locale==='ar'?'arab':'latn',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}).format(new Date(value)),{locale,value});

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en;
 for(const auction of CASES){
  test(`states the rules of ${auction.name} auction in plain Beirut time in ${locale} ${theme}`,async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   await serve(page,auction);
   await page.goto(`/${locale}/watches/${WATCH}`);
   const panel=page.locator('.auction-bid-panel'),rules=panel.locator('details');
   await panel.getByText(t.rules,{exact:true}).click();
   const timing=t[auction.line].replace('{start}',await beirut(page,locale,auction.starts)).replace('{end}',await beirut(page,locale,auction.ends));
   await expect(rules.getByText(timing,{exact:true})).toBeVisible();
   if(locale==='en')await expect(rules.locator('p').first()).toContainText(auction.english);
   await expect(rules.locator('dt')).toHaveText([t.bidStep,t.bidStep]);
   const step=(from:'0'|'1000',by:'10'|'25')=>t.bidStepRule.replace('{amount}',PRICE[locale][from]).replace('{step}',PRICE[locale][by]);
   await expect(rules.locator('dd')).toHaveText([step('0','10'),step('1000','25')]);
   await expect(panel).not.toContainText(t.server);
   await expect(panel,'no machine timestamps').not.toContainText(/\d{4}-\d{2}-\d{2}T/);
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'nothing runs off the side').toBe(true);
  });
 }
}
