import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * FE-82: a brand reads its compatibility rules and adds one without any
 * customer request. The same combination revises the published rule instead of
 * creating a second one, and nobody outside a brand is offered the tab.
 */

const api='/api/web/v1';
const DEALER='6c1e4d2f-3b5a-4c7d-9e8f-1a2b3c4d5e6f',DEALER_ORG='8e7f6a5b-4c3d-4e2f-9a1b-0c9d8e7f6a5b',BRAND='3d2c1b0a-9f8e-4d7c-8b6a-5f4e3d2c1b0a',BRAND_ORG='2b1a0f9e-8d7c-4b6a-9f5e-4d3c2b1a0f9e';
const person=(id:string,organization:string,role:string)=>({access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id,email:'person@example.test',display_name:'Test Person'},principal:{actor:{subject_id:id,session_id:`session-${id}`,organization_id:organization},roles:[role],permissions:[],organizations:[organization],organization_grants:[{organization_id:organization,roles:[role],permissions:[]}]},access_fingerprint:`fingerprint-${id}`});
const dealer=person(DEALER,DEALER_ORG,'dealer'),brand=person(BRAND,BRAND_ORG,'brand');
const uuid=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const part=(n:number,kind:string,en:string,ar:string)=>({id:uuid(n),revision:2,kind,component:kind==='dial'?'dial':'case',label:{en,ar},base_models:['Base-1'],calibers:['CAL-1'],available:true,details:kind==='color'?{swatch:'#123456'}:{}});
const parts=[part(10,'color','Sample blue','أزرق تجريبي'),part(11,'material','Sample steel','فولاذ تجريبي'),part(12,'dial','Sample dial','ميناء تجريبي'),part(13,'sophistication','Sample finishing','تشطيب تجريبي')];
const movement={id:uuid(14),brand_id:BRAND_ORG,revision:3,label_en:'Sample movement',label_ar:'حركة تجريبية',caliber:'CAL-1',cases:['Case-A'],dials:['Dial-A'],hands:['Hands-A'],functions:['date'],quote_minor:100,currency:'USD'};
const published={id:uuid(30),revision:1,option_ids:[uuid(10),uuid(11),uuid(12),uuid(13),uuid(14)],base_model:'Base-1',caliber:'CAL-1',mounting:{case:'Case-A',dial:'Dial-A',hands:'Hands-A',functions:['date']},status:'valid',reason:'Sample technical basis'};

const COPY={
 en:{views:'Brand customization views',rules:'Compatibility rules',brandsOnly:'This page is for brands',valid:'Supported for review',color:'Color: Sample blue',add:'Add rule',exists:'A rule already covers this combination. Publishing updates it.',publish:'Publish current compatibility rule',reason:'Technical compatibility basis',saved:'Compatibility rule saved',manual:'Manual assessment required',movement:'Movement',base:'Base model',colorField:'Color',material:'Material',dial:'Dial',sophistication:'Sophistication',fitCase:'Case fitting',fitDial:'Dial fitting',fitHands:'Hands fitting',chosen:{movement:'Sample movement · CAL-1',color:'Sample blue',material:'Sample steel',dial:'Sample dial',sophistication:'Sample finishing'}},
 ar:{views:'أقسام تخصيص العلامة',rules:'قواعد التوافق',brandsOnly:'هذه الصفحة مخصّصة للعلامات التجارية',valid:'مدعوم للمراجعة',color:'اللون: أزرق تجريبي',add:'إضافة قاعدة',exists:'توجد قاعدة لهذه المجموعة. النشر يحدّثها.',publish:'نشر قاعدة التوافق الحالية',reason:'أساس التوافق الفني',saved:'تم حفظ قاعدة التوافق',manual:'يلزم تقييم يدوي',movement:'الحركة',base:'الطراز الأساسي',colorField:'اللون',material:'المادة',dial:'الميناء',sophistication:'مستوى التخصيص',fitCase:'تركيب العلبة',fitDial:'تركيب الميناء',fitHands:'تركيب العقارب',chosen:{movement:'حركة تجريبية · CAL-1',color:'أزرق تجريبي',material:'فولاذ تجريبي',dial:'ميناء تجريبي',sophistication:'تشطيب تجريبي'}},
} as const;

type Write={path:string;body:Record<string,unknown>};
/** Signs the given person in and answers the page's own requests; anything else is an outage. */
async function serve(page:Page,who:unknown){
 const asked:string[]=[],writes:Write[]=[];
 await page.route('**/api/**',async route=>{
  const request=route.request(),url=new URL(request.url()),key=`${request.method()} ${url.pathname}`;
  asked.push(url.pathname+url.search);
  const rulePath=`${api}/catalog/v1/brands/${BRAND_ORG}/compatibility`;
  const write=request.method()==='PUT'&&url.pathname.startsWith(`${rulePath}/`);
  if(write)writes.push({path:url.pathname,body:request.postDataJSON() as Record<string,unknown>});
  const answer=key===`POST ${api}/identity/v1/accounts/refresh`?{status:200,body:who}
   :key===`GET ${api}/identity/v1/businesses/${BRAND_ORG}`?{status:200,body:{id:BRAND_ORG,public_name:'Sample Brand'}}
   :key===`GET ${api}/catalog/v1/customization-requests`?{status:200,body:{items:[],next_cursor:null}}
   :key===`GET ${rulePath}`?{status:200,body:{items:[published]}}
   :key===`GET ${api}/catalog/v1/brand-options/brands/${BRAND_ORG}`?{status:200,body:{brand:{organization_id:BRAND_ORG},items:parts}}
   :key===`GET ${api}/catalog/v1/options/movement`&&url.searchParams.get('brand_id')===BRAND_ORG?{status:200,body:{items:[movement],total:1,next_after:null}}
   :write?{status:200,body:{id:url.pathname.split('/').pop(),revision:2}}
   :{status:503,body:{error:{code:'unavailable',request_id:'support-test'}}};
  await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
 });
 return {asked,writes};
}

for(const {locale,theme} of PREFERENCES){
 const copy=COPY[locale];

 test(`a brand reads its rules and revises one with no customer request in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const {writes}=await serve(page,brand);
  await page.goto(`/${locale}/business/customizations`);
  const main=page.locator('main');
  await main.getByRole('radiogroup',{name:copy.views}).getByRole('radio',{name:copy.rules}).click();
  await expect(page).toHaveURL(/[?&]tab=rules(&|$)/);
  await expect(main.getByRole('heading',{level:2,name:'Base-1 · CAL-1'})).toBeVisible();
  await expect(main.getByText(copy.valid,{exact:true})).toBeVisible();
  await expect(main.getByText(copy.color,{exact:true})).toBeVisible();
  await main.getByRole('button',{name:copy.add,exact:true}).click();
  const choose=async(label:string,option:string)=>{
   await main.getByRole('combobox',{name:new RegExp(`^${label}: `)}).click();
   await page.getByRole('option',{name:option,exact:true}).click();
   // The list fades out before it leaves, and a scroll in that moment can move it over the next control.
   await expect(page.locator('.bt-popover')).toHaveCount(0);
  };
  await choose(copy.movement,copy.chosen.movement);
  await choose(copy.base,'Base-1');
  await choose(copy.colorField,copy.chosen.color);
  await choose(copy.material,copy.chosen.material);
  await choose(copy.dial,copy.chosen.dial);
  await choose(copy.sophistication,copy.chosen.sophistication);
  await choose(copy.fitCase,'Case-A');
  await choose(copy.fitDial,'Dial-A');
  await choose(copy.fitHands,'Hands-A');
  await main.getByRole('checkbox',{name:'date'}).check();
  await expect(main.getByText(copy.exists,{exact:true})).toBeVisible();
  const publish=main.getByRole('button',{name:copy.publish,exact:true});
  await expect(publish).toBeDisabled();
  await main.getByRole('textbox',{name:copy.reason}).fill('Checked on the bench');
  await publish.click();
  await expect(main.getByText(copy.saved,{exact:true})).toBeVisible();
  expect(writes).toEqual([{path:`${api}/catalog/v1/brands/${BRAND_ORG}/compatibility/${published.id}`,body:{
   expected_revision:1,base_model:'Base-1',caliber:'CAL-1',option_ids:published.option_ids,
   option_revisions:{[uuid(10)]:2,[uuid(11)]:2,[uuid(12)]:2,[uuid(13)]:2,[uuid(14)]:3},
   mounting:published.mounting,status:'manual_assessment',reason:'Checked on the bench',
  }}]);
 });

 test(`a dealer never sees the rules tab in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const {asked}=await serve(page,dealer);
  await page.goto(`/${locale}/business/customizations?tab=rules`);
  const main=page.locator('main');
  await expect(main.getByRole('heading',{level:2,name:copy.brandsOnly})).toBeVisible();
  await expect(main.getByRole('radiogroup')).toHaveCount(0);
  expect(asked.filter(path=>path.includes('/compatibility')||path.includes('/brand-options')),'no rule or option is fetched for a dealer').toEqual([]);
 });
}
