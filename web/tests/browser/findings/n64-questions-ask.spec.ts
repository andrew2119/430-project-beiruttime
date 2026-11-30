import {expect,test,type Page} from '@playwright/test';
import type {Photo,WatchDetail} from '@contracts/contracts-catalog/discovery';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import {openAtRest} from '../visual/at-rest';
import {copy} from '../../../features/listing-questions/copy';
import accountEn from '../../../features/identity/en.json';
import accountAr from '../../../features/identity/ar.json';

/*
 * Anyone on a watch page can open that watch's questions without typing a
 * listing reference. A guest meets the sign-in wall and signing in returns them
 * to the same watch's questions; a buyer checks earlier answers and sends a
 * question; the seller answers and is offered no ask form.
 */

const NOW=new Date('2026-11-28T10:00:00Z');
const api='/api/web/v1';
const USER='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const WATCH='2b3c4d5e-6f70-4a81-9b2c-3d4e5f6a7b8c';
const session=(role:'buyer'|'private_seller')=>({access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:USER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:USER,session_id:'session-1',organization_id:null},roles:[role],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'});
const photo:Photo={id:'photo-1',url:'/demo/watches/omega-x33-mars.jpg',alt:'Watch photo',alt_ar:'صورة الساعة',credit:null};
const watch:WatchDetail={
 id:WATCH,revision:3,title:'Steel chronograph',brand:'Atelier',model:'A-100',location:'Beirut',
 price:{amount:'2400.00',currency:'USD'},sale_mode:'fixed',sale_state:'available',thumbnail:photo,
 published_at:'2026-11-01T10:00:00Z',ends_at:null,demo:true,
 description:'A worn steel case.',condition:'Good',included_items:['box'],modified:false,modified_parts:[],
 photos:[photo],media_state:'available',history_next_cursor:null,history_revision:1,history:[],
 seller:{id:'seller-1',city:'Beirut',display_name:'Seller',kind:'private',completed_sales:3,joined_at:'2025-01-01T00:00:00Z'},
 assurance:{kind:'private_inspection',status:'passed'},
};
const rows=[
 {id:'question-1',question:'Which items are included with this watch?',answer:'The box and the spare links.',seller:'seller-1',revision:2},
 {id:'question-2',question:'When was it last serviced?',answer:null,seller:'seller-1',revision:1},
];
type Who='guest'|'buyer'|'seller';
type Sent={key:string;body:Record<string,unknown>|undefined};
/** Answers the watch, the session and the questions; anything else is an outage. */
async function serve(page:Page,who:Who){
 const sent:Sent[]=[];
 let signed:Who=who;
 await page.clock.setFixedTime(NOW);
 await page.route('**/api/**',async route=>{
  const request=route.request(),address=new URL(request.url()),key=`${request.method()} ${address.pathname}`;
  const body=request.postData()?JSON.parse(request.postData()!):undefined;
  sent.push({key,body});
  const login=key===`POST ${api}/identity/v1/accounts/login`;if(login&&signed==='guest')signed='buyer';
  const questions=`${api}/communications/v1/listing-questions/${WATCH}`;
  const reply=login||key===`POST ${api}/identity/v1/accounts/refresh`
    ?signed==='guest'?{status:401,body:{error:{code:'unauthenticated',request_id:'finding-test'}}}:{status:200,body:session(signed==='seller'?'private_seller':'buyer')}
   :key===`GET ${api}/catalog/v1/discovery/watches/${WATCH}`?{status:200,body:watch}
   :signed!=='guest'&&key===`GET ${questions}`?{status:200,body:{items:rows,total:rows.length,page:0,watch_id:WATCH,source_revision:3,can_answer:signed==='seller',can_moderate:false,assigned_question_ids:[]}}
   :signed!=='guest'&&key===`POST ${questions}/suggest`?{status:200,body:{items:[rows[0]],total:1,page:0}}
   :signed!=='guest'&&key===`POST ${questions}/commands`?{status:200,body:{operation_id:body.operation_id,question_id:body.question_id,state:'published',revision:1}}
   :{status:503,body:{error:{code:'unavailable',request_id:'finding-test'}}};
  await route.fulfill({status:reply.status,contentType:'application/json',body:JSON.stringify(reply.body)});
 });
 return sent;
}
const fits=async(page:Page)=>expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'nothing runs off the side').toBe(true);

for(const {locale,theme} of PREFERENCES){
 const c=copy[locale==='ar'?'ar':'en'],account=locale==='ar'?accountAr:accountEn;
 const next=encodeURIComponent(`/questions?listing=${WATCH}`);

 test(`a guest goes from the watch to its questions and signs in to ask in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,'guest');
  await page.goto(`/${locale}/watches/${WATCH}`);
  const ask=page.locator('[data-watch-ask]').getByRole('link',{name:c.ask,exact:true});
  await expect(ask).toHaveAttribute('href',`/${locale}/questions?listing=${WATCH}`);
  await ask.click();
  const wall=page.getByRole('region',{name:account.wallTitle});
  await expect(wall.getByText(account.wallQuestions,{exact:true})).toBeVisible();
  await expect(wall.getByRole('link',{name:account.register,exact:true})).toHaveAttribute('href',`/${locale}/account?mode=register&next=${next}`);
  await expect(page.getByRole('textbox',{name:c.question}),'no form before sign-in').toHaveCount(0);
  await wall.getByRole('link',{name:account.signin,exact:true}).click();
  const form=page.locator('.account-form');
  await form.locator('input[name="email"]').fill('buyer@example.test');
  await form.locator('input[name="password"]').fill('correct horse battery staple');
  await form.getByRole('button',{name:account.signinSubmit,exact:true}).click();
  await expect(page).toHaveURL(new RegExp(`/${locale}/questions\\?listing=${WATCH}$`));
  await expect(page.getByRole('textbox',{name:c.question})).toBeVisible();
 });

 test(`a buyer checks earlier answers, then sends a question in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const sent=await serve(page,'buyer');
  await page.goto(`/${locale}/questions?listing=${WATCH}`);
  await expect(page.getByText(rows[1].question,{exact:true})).toBeVisible();
  const send=page.getByRole('button',{name:c.send,exact:true});
  await page.getByRole('textbox',{name:c.question}).fill('Does it come with the original box?');
  await expect(send,'checked against earlier answers first').toBeDisabled();
  await page.getByRole('button',{name:c.check,exact:true}).click();
  await expect(page.locator('[data-matches]').getByText(rows[0].answer!,{exact:true})).toBeVisible();
  await send.click();
  await expect(page.getByText(c.done,{exact:true})).toBeVisible();
  const command=sent.find(item=>item.key.endsWith('/commands'))!.body!;
  expect(command).toMatchObject({kind:'ask',watch_id:WATCH,source_revision:3,text:'Does it come with the original box?'});
 });

 test(`the seller answers and is offered no ask form in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,'seller');
  await page.goto(`/${locale}/questions?listing=${WATCH}`);
  await expect(page.getByRole('button',{name:c.actions,exact:true})).toHaveCount(rows.length);
  await expect(page.getByRole('textbox',{name:c.question}),'no ask form').toHaveCount(0);
 });

 test(`questions without a chosen watch point to the watches in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,'guest');
  await page.goto(`/${locale}/questions`);
  await expect(page.getByText(c.pick,{exact:true})).toBeVisible();
  await expect(page.getByRole('main').getByRole('textbox')).toHaveCount(0);
 });
}

const SIZES=[{width:1440,height:1700},{width:390,height:2600}];
for(const locale of ['en','ar'] as const)for(const size of SIZES){
 test(`questions pictures in ${locale} at ${size.width}`,async({page,context,baseURL})=>{
  const c=copy[locale],account=locale==='ar'?accountAr:accountEn;
  await chooseTheme(context,baseURL!,'light');
  await page.setViewportSize(size);
  const picture=async(name:string)=>{
   await fits(page);
   const path=test.info().outputPath(`${name}-${locale}-${size.width}.png`);
   await page.screenshot({path});
   await test.info().attach(`${name}-${locale}-${size.width}`,{path,contentType:'image/png'});
  };
  await serve(page,'guest');
  await page.goto(`/${locale}/watches/${WATCH}`);
  await page.locator('[data-watch-ask]').scrollIntoViewIfNeeded();
  await picture('questions-watch-guest');
  await openAtRest(page,`/${locale}/questions?listing=${WATCH}`);
  await expect(page.getByRole('region',{name:account.wallTitle})).toBeVisible();
  await picture('questions-guest');
  for(const who of ['buyer','seller'] as const){
   await page.unrouteAll({behavior:'wait'});
   await serve(page,who);
   await openAtRest(page,`/${locale}/questions?listing=${WATCH}`);
   await expect(page.getByText(rows[1].question,{exact:true})).toBeVisible();
   await picture(`questions-${who}`);
  }
 });
}
