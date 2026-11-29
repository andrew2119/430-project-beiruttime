import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * FE-83: a brand adds, edits and retires its colour, material and dial options
 * on the customization page. An unanswered save is retried with the same key,
 * and nobody outside a brand is offered the tab.
 */

const api='/api/web/v1';
const BUYER='6c1e4d2f-3b5a-4c7d-9e8f-1a2b3c4d5e6f',BUYER_ORG='8e7f6a5b-4c3d-4e2f-9a1b-0c9d8e7f6a5b',BRAND='3d2c1b0a-9f8e-4d7c-8b6a-5f4e3d2c1b0a',BRAND_ORG='2b1a0f9e-8d7c-4b6a-9f5e-4d3c2b1a0f9e';
const person=(id:string,organization:string,role:string)=>({access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id,email:'person@example.test',display_name:'Test Person'},principal:{actor:{subject_id:id,session_id:`session-${id}`,organization_id:organization},roles:[role],permissions:[],organizations:[organization],organization_grants:[{organization_id:organization,roles:[role],permissions:[]}]},access_fingerprint:`fingerprint-${id}`});
const buyer=person(BUYER,BUYER_ORG,'buyer'),brand=person(BRAND,BRAND_ORG,'brand');
const uuid=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const steel={id:uuid(11),revision:4,kind:'material',component:'case',label:{en:'Sample steel',ar:'فولاذ تجريبي'},base_models:['Base-1'],calibers:['CAL-1'],available:true,details:{material:{en:'Steel',ar:'فولاذ'},grade:'316L',construction:'solid',substrate:null,thickness_micrometers:null}};

const COPY={
 en:{tab:'My options',brandsOnly:'This page is for brands',headings:['Color options','Material options','Dial options'],add:'Add color',save:'Save option',retry:'Try the same save again',check:'Check the marked fields.',pending:'The save is not confirmed. Try the same save again before making another change.',saved:'Option saved',edit:'Edit Sample steel',retire:'Retire Sample steel',confirm:'Retire this option',retired:'Retired',component:'Part of the watch',part:'Case',grade:'Grade',fields:{'Option name in English':'Sample blue','Option name in Arabic':'أزرق تجريبي','Base models':'Base-1','Calibers':'CAL-1','Color name in English':'Blue','Color name in Arabic':'أزرق','Finish in English':'Matte','Finish in Arabic':'غير لامع','Color swatch':'#123456'},label:'Sample blue'},
 ar:{tab:'خياراتي',brandsOnly:'هذه الصفحة مخصّصة للعلامات التجارية',headings:['خيارات الألوان','خيارات المواد','خيارات الموانئ'],add:'إضافة لون',save:'حفظ الخيار',retry:'إعادة محاولة الحفظ نفسه',check:'راجع الحقول المحددة.',pending:'لم يُؤكد الحفظ. أعد محاولة الحفظ نفسه قبل إجراء تغيير آخر.',saved:'تم حفظ الخيار',edit:'تعديل فولاذ تجريبي',retire:'سحب فولاذ تجريبي',confirm:'سحب هذا الخيار',retired:'مسحوب',component:'جزء الساعة',part:'العلبة',grade:'الدرجة',fields:{'اسم الخيار بالإنكليزية':'Sample blue','اسم الخيار بالعربية':'أزرق تجريبي','الطُرز الأساسية':'Base-1','العيارات':'CAL-1','اسم اللون بالإنكليزية':'Blue','اسم اللون بالعربية':'أزرق','التشطيب بالإنكليزية':'Matte','التشطيب بالعربية':'غير لامع','عيّنة اللون':'#123456'},label:'أزرق تجريبي'},
} as const;

type Write={path:string;key:string|undefined;body:Record<string,unknown>};
/** Answers the page's own requests from a catalogue that keeps what was saved; `lost` first saves get no answer. */
async function serve(page:Page,who:unknown,lost=0){
 const asked:string[]=[],writes:Write[]=[];
 const items:Record<string,unknown>[]=[{...steel}];
 let unanswered=lost;
 await page.route('**/api/**',async route=>{
  const request=route.request(),url=new URL(request.url()),key=`${request.method()} ${url.pathname}`;
  asked.push(url.pathname+url.search);
  const root=`${api}/catalog/v1/brand-options/brands/${BRAND_ORG}`;
  let answer:{status:number;body:unknown}={status:503,body:{error:{code:'unavailable',request_id:'support-test'}}};
  if(key===`POST ${api}/identity/v1/accounts/refresh`)answer={status:200,body:who};
  else if(key===`GET ${api}/identity/v1/businesses/${BRAND_ORG}`)answer={status:200,body:{id:BRAND_ORG,public_name:'Sample Brand'}};
  else if(key===`GET ${root}`)answer={status:200,body:{brand:{organization_id:BRAND_ORG},items}};
  else if(request.method()==='PUT'&&url.pathname.startsWith(`${root}/`)){
   const body=request.postDataJSON() as Record<string,unknown>,[kind,id]=url.pathname.slice(root.length+1).split('/');
   writes.push({path:url.pathname,key:request.headers()['idempotency-key'],body});
   if(unanswered>0)unanswered-=1;
   else{
    const {expected_revision,...definition}=body,revision=Number(expected_revision)+1;
    const saved={...definition,id,kind,revision},at=items.findIndex(item=>item.id===id);
    if(at<0)items.push(saved);else items[at]=saved;
    answer={status:200,body:{id,revision}};
   }
  }
  await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
 });
 return {asked,writes};
}

for(const {locale,theme} of PREFERENCES){
 const copy=COPY[locale];

 test(`a brand adds a color and retries an unanswered save in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const {writes}=await serve(page,brand,1);
  await page.goto(`/${locale}/business/customizations?tab=options`);
  const main=page.locator('main');
  await expect(main.getByRole('radio',{name:copy.tab})).toHaveAttribute('aria-checked','true');
  await expect(main.getByRole('heading',{level:2})).toHaveText([...copy.headings]);
  await main.getByRole('button',{name:copy.add,exact:true}).click();
  const save=main.getByRole('button',{name:copy.save,exact:true});
  await save.click();
  await expect(main.getByText(copy.check,{exact:true})).toBeVisible();
  expect(writes,'nothing incomplete is sent').toEqual([]);
  await main.getByRole('combobox',{name:new RegExp(`^${copy.component}: `)}).click();
  await page.getByRole('option',{name:copy.part,exact:true}).click();
  // The list fades out before it leaves, and a scroll in that moment can move it over the next control.
  await expect(page.locator('.bt-popover')).toHaveCount(0);
  for(const [label,value] of Object.entries(copy.fields))await main.getByRole('textbox',{name:label,exact:true}).fill(value);
  await save.click();
  await expect(main.getByText(copy.pending,{exact:true})).toBeVisible();
  await main.getByRole('button',{name:copy.retry,exact:true}).click();
  await expect(main.getByText(copy.saved,{exact:true})).toBeVisible();
  await expect(main.getByRole('heading',{level:3,name:copy.label})).toBeVisible();
  expect(writes).toHaveLength(2);
  expect(writes[0].key).toBeTruthy();
  expect(writes[1],'the same save, key and body').toEqual(writes[0]);
  expect(writes[0].body).toMatchObject({expected_revision:0,component:'case',available:true,details:{coating:null,swatch:'#123456'}});
 });

 test(`a brand edits and retires an option in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const {writes}=await serve(page,brand);
  await page.goto(`/${locale}/business/customizations?tab=options`);
  const main=page.locator('main');
  await main.getByRole('button',{name:copy.edit,exact:true}).click();
  await main.getByRole('textbox',{name:copy.grade,exact:true}).fill('904L');
  await main.getByRole('button',{name:copy.save,exact:true}).click();
  await expect(main.getByText(copy.saved,{exact:true})).toBeVisible();
  await main.getByRole('button',{name:copy.retire,exact:true}).click();
  await main.getByRole('button',{name:copy.confirm,exact:true}).click();
  await expect(main.getByText(copy.retired,{exact:true})).toBeVisible();
  await expect(main.getByRole('button',{name:copy.retire,exact:true})).toHaveCount(0);
  expect(writes.map(write=>write.path)).toEqual(Array(2).fill(`${api}/catalog/v1/brand-options/brands/${BRAND_ORG}/material/${steel.id}`));
  expect(writes[0].body).toMatchObject({expected_revision:4,available:true,details:{grade:'904L'}});
  expect(writes[1].body).toMatchObject({expected_revision:5,available:false,details:{grade:'904L'}});
  expect(writes[1].key).not.toBe(writes[0].key);
 });

 test(`a buyer never sees the options tab in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const {asked}=await serve(page,buyer);
  await page.goto(`/${locale}/business/customizations?tab=options`);
  const main=page.locator('main');
  await expect(main.getByRole('heading',{level:2,name:copy.brandsOnly})).toBeVisible();
  await expect(main.getByRole('radiogroup')).toHaveCount(0);
  expect(asked.filter(path=>path.includes('/brand-options')),'no option is fetched for a buyer').toEqual([]);
 });
}
