import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import en from '../../../features/service-directory/en.json';
import ar from '../../../features/service-directory/ar.json';
import {tourFor} from '../../../features/lab/tour';
import {storyRun} from '../../../features/lab/run';

/*
 * The care-request step of a story run opens the care directory pinned on the run's own shop.
 * The directory lists 20 shops a page in an order unrelated to the run, so once many runs exist the
 * run's shop is past page 1 (here only on page 3 of 45 shops). The page must show that shop's detail and
 * "Save this service choice" at once, without pressing "Load more businesses", and the choice saved
 * must carry the run shop's id.
 */

const api='/api/web/v1',directory=`${api}/service-operations/v1/directory`;
const PERSON='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const RUN_SHOP='55555555-5555-4555-8555-555555555555';
const shopId=(index:number)=>`00000000-0000-4000-8000-${String(index).padStart(12,'0')}`;
const listed=(id:string,name:string)=>({organization_id:id,revision:1,display_name:name,kind:'dealer',sample:false,capabilities:['maintenance'],contact:'+961 1 000 000',visit_en:'By appointment',visit_ar:'بموعد مسبق',scope_en:'Servicing for mechanical watches',scope_ar:'صيانة الساعات الميكانيكية'});
const businesses=Array.from({length:45},(_,index)=>index===42?listed(RUN_SHOP,'Sample Watch House run-00000001'):listed(shopId(index),`Other shop ${index+1}`));
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:PERSON,email:'person@example.test',display_name:'Test Person'},principal:{actor:{subject_id:PERSON,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};

/** Signs the run buyer in and serves the directory 20 shops a page; records the choices saved. */
async function serve(page:Page){
 const saved:{organization_id?:string}[]=[];
 await page.route('**/api/**',async route=>{
  const request=route.request(),url=new URL(request.url()),path=url.pathname;
  const found=businesses.find(business=>path===`${directory}/businesses/${business.organization_id}`);
  let answer:{status:number;body:unknown};
  if(path===`${api}/identity/v1/accounts/refresh`)answer={status:200,body:session};
  else if(path===`${directory}/businesses`){
   const after=url.searchParams.get('after'),start=after?businesses.findIndex(business=>business.organization_id===after)+1:0;
   const items=businesses.slice(start,start+20);
   answer={status:200,body:{items,total:businesses.length,next_after:start+20<businesses.length?items[items.length-1].organization_id:null}};
  }
  else if(found)answer={status:200,body:found};
  else if(path===`${directory}/choices/current`)answer={status:200,body:{choice:null}};
  else if(path===`${directory}/choices`&&request.method()==='POST'){
   const body=request.postDataJSON();
   saved.push(body);
   answer={status:201,body:{id:'99999999-9999-4999-8999-999999999999',...body,state:'active',revision:1}};
  }
  else answer={status:503,body:{error:{code:'unavailable',request_id:'care-pinned'}}};
  await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
 });
 return saved;
}

test('the care-request step opens the directory on the run shop',()=>{
 const run=storyRun({set:'run-00000001',ids:Object.fromEntries(['auctionWatch','buyNowWatch','offerWatch','rivalWatch','staffBusiness'].map(name=>[name,RUN_SHOP]))});
 const step=tourFor(run).find(candidate=>candidate.id==='care-request');
 expect(step?.path).toBe(`/services?business=${RUN_SHOP}`);
});

for(const {locale,theme} of PREFERENCES){
 const t=locale==='ar'?ar:en;

 test(`a run shop on page 3 shows its detail and the save button without loading more in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  // The how to try it panel floats over the page by design; start with it folded so it does not sit on the button.
  await page.addInitScript(()=>localStorage.setItem('bt-lab-progress',JSON.stringify({done:[],hidden:true})));
  await page.setViewportSize({width:1440,height:900});
  const saved=await serve(page);
  await page.goto(`/${locale}/services?business=${RUN_SHOP}`);
  const detail=page.locator('.directory-detail');
  await expect(detail.getByText('Sample Watch House run-00000001').first()).toBeVisible();
  const choose=detail.getByRole('button',{name:t.choose,exact:true});
  await expect(choose).toBeVisible();
  await expect(page.getByRole('button',{name:t.more,exact:true})).toBeVisible();
  await choose.click();
  await expect.poll(()=>saved.length).toBe(1);
  expect(saved[0].organization_id).toBe(RUN_SHOP);
 });
}
