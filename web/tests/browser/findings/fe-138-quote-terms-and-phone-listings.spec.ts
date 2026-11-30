import {expect,test,type Locator,type Page} from '@playwright/test';
import {chooseTheme} from '../fixtures/worst-case';
import {shot} from '../visual/shot';

/**
 * Census rows F52 and F9, from the 30 Nov walk. On the Arabic quote pages the full stop of a
 * shop's English text sat on the wrong side. On a phone the seller's listing cards showed
 * neither price nor status. Every record here is sample data.
 */
const api='/api/web/v1';
const PERSON='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d',SHOP='8192a3b4-c5d6-4e7f-8091-a2b3c4d5e6f7';
const session=(role:'buyer'|'private_seller')=>({access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:PERSON,email:'person@example.test',display_name:'Test Person'},
 principal:{actor:{subject_id:PERSON,session_id:'session-1',organization_id:null},roles:[role],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'});
const TERMS={diagnosis:'The crystal is cracked.',warranty_terms:'Six months on the fitted part.',modification_terms:'No other part is changed.',indicative_basis:'Based on the bench check.'};
const amounts={parts_minor:20000,labor_minor:0,assessment_fee_minor:0,platform_fee_minor:1000,seller_commission_minor:1000,seller_net_minor:19000,payable_minor:20000};
const accepted=(kind:'brand'|'repair')=>({id:'a3b4c5d6-e7f8-4091-a2b3-c4d5e6f70819',revision:1,kind,source_id:'b4c5d6e7-f809-41a2-b3c4-d5e6f708192a',source_revision:1,assessment_id:'c5d6e7f8-091a-42b3-84d5-e6f708192a3b',assessment_revision:1,buyer_id:PERSON,organization_id:SHOP,author_id:SHOP,
 ...TERMS,currency:'USD',lines:[{id:'line-1',label:'Crystal',kind:'part',mandatory:true,part_reference:null,amount_minor:20000}],assessment_fee_minor:0,return_fee_minor:0,indicative_min_minor:18000,indicative_max_minor:22000,lead_time_days:7,
 expires_at:'2026-12-05T10:00:00Z',economics_expires_at:null,terms_digest:'digest',policy:{sample:true,schedule_id:'usd-job-v2',revision:2,buyer_fee_bps:0,business_fee_bps:500,seller_commission_bps:500,rounding:'half_up',minor_unit_exponent:2},
 full_total:amounts,state:'accepted',decision:{state:'accepted',actor_id:PERSON,accepted_at:'2026-11-27T09:00:00Z',selected_line_ids:['line-1'],amounts,terms_digest:'digest',accepted_fee_lines:{}}});
const listing=(id:string,status:'draft'|'published',model:string)=>({id,revision:2,status,seller_type:'private',seller_label:'Test Person',physical_watch_id:SHOP,is_demo:false,is_hidden:false,
 facts:{brand:'Sample',model,reference:'S-100',year:2019,condition:'Good',component_wear:{},location:'Beirut',included:['box'],no_documents:false,modified:false,modifications:[],ownership_confirmed:true,sale_mode:'fixed_price',currency:'USD',price_minor:42000},
 photo_ids:[],cover_id:null,published_at:status==='published'?'2026-11-20T09:00:00Z':null,updated_at:'2026-11-26T09:00:00Z',rules_version:null,fee_snapshot:null});

/** Signs the person in and answers the page's own reads; anything else is an outage. */
async function serve(page:Page,role:'buyer'|'private_seller',answers:Record<string,unknown>){
 await page.clock.setFixedTime(new Date('2026-11-28T10:00:00Z'));
 await page.route('**/api/**',async route=>{
  const request=route.request(),key=`${request.method()} ${new URL(request.url()).pathname}`;
  const body=key===`POST ${api}/identity/v1/accounts/refresh`?session(role):answers[key];
  await route.fulfill({status:body?200:503,contentType:'application/json',body:JSON.stringify(body??{error:{code:'unavailable',request_id:'finding-test'}})});
 });
}
/** The closing full stop is drawn to the right of the letter before it, as English reads. */
const stopAtEnd=(paragraph:Locator)=>paragraph.evaluate((element)=>{
 const text=document.createTreeWalker(element,NodeFilter.SHOW_TEXT).nextNode() as Text;
 const box=(index:number)=>{const range=document.createRange();range.setStart(text,index);range.setEnd(text,index+1);return range.getBoundingClientRect();};
 return box(text.length-1).left>=box(text.length-2).right-1;
});
const SCREENS=[{width:1440,height:900},{width:390,height:844}] as const;
/* The listing cards are also held to the narrower common phone. */
const CARD_SCREENS=[...SCREENS,{width:360,height:780}] as const;

test('a shop’s English quote text keeps its full stop at the end on both quote pages',async({page,context,baseURL})=>{
 await chooseTheme(context,baseURL!,'light');
 await serve(page,'buyer',Object.fromEntries((['brand','repair'] as const).map((kind)=>[`GET ${api}/pricing/v1/${kind}-quotes`,{items:[accepted(kind)],unavailable:[],total:1,page:1,page_size:10}])));
 for(const screen of SCREENS)for(const locale of ['ar','en'] as const)for(const route of ['repair-quotes','brand-quotes'] as const){
  await page.setViewportSize(screen);
  await page.goto(`/${locale}/${route}`);
  for(const sentence of Object.values(TERMS)){
   const paragraph=page.locator('.l14-terms').filter({hasText:sentence});
   await expect(paragraph).toBeVisible();
   expect(await stopAtEnd(paragraph),`${locale} ${route} ${screen.width}: ${sentence}`).toBe(true);
  }
  await shot(page,`census-f52-${route}-${locale}-${screen.width}`,{fullPage:true});
 }
});

test('a seller’s listing cards show price and status on a phone and on a wide screen',async({page,context,baseURL})=>{
 await chooseTheme(context,baseURL!,'light');
 const stock={items:[listing('a3b4c5d6-e7f8-4091-a2b3-c4d5e6f70819','published','Field Automatic'),listing('c5d6e7f8-091a-42b3-84d5-e6f708192a3b','draft','Dive Quartz'),
  /* The widest status words beside a seven-figure price. */
  {...listing('d6e7f809-1a2b-43c4-95e6-f708192a3b4c','draft','Pilot Chronograph'),status:'publication_pending',facts:{...listing(SHOP,'draft','Pilot Chronograph').facts,price_minor:125000000}}],next_cursor:null,counts:{draft:1,publication_pending:1,published:1}};
 await serve(page,'private_seller',{[`GET ${api}/catalog/v1/seller/listings`]:stock});
 for(const screen of CARD_SCREENS)for(const locale of ['ar','en'] as const){
  await page.setViewportSize(screen);
  await page.goto(`/${locale}/seller/listings`);
  const rows=page.locator('.le-watch-row');
  await expect(rows).toHaveCount(3);
  for(const row of await rows.all()){
   await expect(row.locator('.le-row-price')).toBeVisible();
   await expect(row.locator('.le-row-price')).toContainText(/420|٤٢٠|250|٢٥٠/);
   await expect(row.locator('.le-row-status')).toBeVisible();
   await expect(row.locator('.le-row-status')).not.toHaveText('');
   // The drawn price and badge, not their columns, so spilled text is caught.
   const card=(await row.boundingBox())!;
   const price=(await row.locator('.le-row-price .bt-figure').boundingBox())!,badge=(await row.locator('.le-row-status .bt-badge').boundingBox())!;
   for(const box of [price,badge])expect(box.x>=card.x&&box.x+box.width<=card.x+card.width+1,`${screen.width} ${locale}: inside its card`).toBe(true);
   const apart=price.x+price.width<=badge.x+1||badge.x+badge.width<=price.x+1||price.y+price.height<=badge.y+1||badge.y+badge.height<=price.y+1;
   expect(apart,`${screen.width} ${locale}: price and status do not overlap`).toBe(true);
  }
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'nothing runs off the side').toBe(true);
  await shot(page,`census-f9-listings-${locale}-${screen.width}`,{fullPage:true});
 }
});
