import {expect,test,type Page} from '@playwright/test';
import {tourSteps} from '../../../features/lab/tour';

/*
 * On a step that needs typing the step card has a "Fill in the sample answers" button. Pressed on
 * the seller's application, it fills the three text boxes with made-up values and puts a made-up
 * DEMO text file in each file box, and it never presses Submit. English and Arabic.
 * The key here is a made-up one of the right shape.
 * Runs only where the Lab is drawn: the Demo Lab look workflow serves the build with the Lab on.
 */

test.skip(process.env.BT_DEMO_LAB!=='on','the Lab is drawn only on the demo copy');

const api='/api/web/v1';
const SUBJECT='00000009-2a4d-4e6f-8a9b-000000000001';
const MADE_UP_KEY=`made-up-key-${'0'.repeat(32)}`;
const ids=tourSteps.map(step=>step.id);
const FILL={en:'Fill in the sample answers',ar:'املأ الإجابات التجريبية'} as const;
const SHOW_HOW_TO={en:'Show how to try it',ar:'اعرض خطوات التجربة'} as const;
const BOXES={
 en:{name:'Made-up identity name',contact:'Contact reference',payout:'Made-up payout reference'},
 ar:{name:'اسم هوية مختلَق',contact:'مرجع التواصل',payout:'مرجع دفع مختلَق'},
} as const;
const seller={
 access_token:'test-token',token_type:'Bearer',expires_in:900,
 account:{id:SUBJECT,email:'seller@example.test',display_name:'Test Seller'},
 principal:{actor:{subject_id:SUBJECT,session_id:'session-9',organization_id:null},roles:['buyer','private_seller'],permissions:[],organizations:[],organization_grants:[]},
 access_fingerprint:'fingerprint-9',
};

async function serve(page:Page,sent:string[]){
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
  const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(key===`POST ${api}/identity/v1/accounts/refresh`)return json(seller);
  if(request.method()==='POST')sent.push(key);
  if(key===`GET ${api}/identity/v1/private-seller/applications/me`)return json({error:{code:'not_found',request_id:'lab-fill'}},404);
  return json({error:{code:'unavailable',request_id:'lab-fill'}},503);
 });
}

for(const locale of ['en','ar'] as const){
 test(`the seller's sample answers fill the application and never send it, in ${locale}`,async({page})=>{
  const sent:string[]=[];
  await serve(page,sent);
  await page.addInitScript(([key,done])=>{
   if(!sessionStorage.getItem('lab-fill-seeded')){
    sessionStorage.setItem('lab-fill-seeded','1');
    localStorage.setItem('bt-lab-key',key as string);
    localStorage.setItem('bt-lab-progress',JSON.stringify({done,hidden:false}));
   }
  },[MADE_UP_KEY,ids.slice(0,ids.indexOf('seller-applies'))] as const);
  await page.goto(`/${locale}/seller/verification`);
  const show=page.getByRole('button',{name:SHOW_HOW_TO[locale]});
  if(await show.isVisible().catch(()=>false))await show.click();
  const fill=page.locator('.lab-panel .lab-step[aria-current="step"]').getByRole('button',{name:FILL[locale]});
  await expect(fill,'the step offers the fill button').toBeVisible({timeout:20_000});
  await fill.click();
  const boxes=BOXES[locale];
  for(const name of Object.values(boxes))await expect(page.getByLabel(name),`${name} is filled`).not.toHaveValue('');
  for(const field of ['identity_evidence','possession_evidence']){
   const file=await page.locator(`input[name="${field}"]`).evaluate(async(input:HTMLInputElement)=>({name:input.files?.[0]?.name,text:await input.files?.[0]?.text()}));
   expect(file.name,'a text file').toMatch(/\.txt$/);
   expect(file.text,'a made-up DEMO file').toMatch(/^DEMO:/);
  }
  await page.waitForTimeout(500);
  expect(sent,'nothing was sent').toEqual([]);
 });
}
