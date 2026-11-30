import {expect,test,type Page} from '@playwright/test';
import type {Photo,WatchDetail} from '@contracts/contracts-catalog/discovery';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import {openAtRest} from '../visual/at-rest';
import {copy} from '../../../features/listing-questions/copy';
import accountEn from '../../../features/identity/en.json';
import accountAr from '../../../features/identity/ar.json';
import discoveryEn from '../../../features/discovery/en.json';
import discoveryAr from '../../../features/discovery/ar.json';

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
async function serve(page:Page,who:Who,shown:WatchDetail=watch){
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
   :key===`GET ${api}/catalog/v1/discovery/watches/${WATCH}`?{status:200,body:shown}
   :signed!=='guest'&&key===`GET ${questions}`?{status:200,body:{items:rows,total:rows.length,page:0,watch_id:WATCH,source_revision:3,can_ask:signed==='buyer',can_answer:signed==='seller',can_moderate:false,assigned_question_ids:[],unlisted:[]}}
   :key===`GET ${api}/catalog/v1/listings/${WATCH}`?{status:200,body:{status:'published',facts:{sale_mode:'fixed_price'}}}
   :signed!=='guest'&&key===`POST ${questions}/suggest`?{status:200,body:body.text===rows[0].question?{items:[rows[0]],total:1,page:0}:{items:[],total:0,page:0}}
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
  await expect(wall.getByText(watch.title,{exact:true}),'the wall names the watch').toBeVisible();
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

 test(`a guest whose watch details fail to load can try again in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,'guest');
  let down=true;
  await page.route(`**${api}/catalog/v1/discovery/watches/${WATCH}`,route=>down?route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:{code:'unavailable',request_id:'finding-test'}})}):route.fallback());
  await page.goto(`/${locale}/questions?listing=${WATCH}`);
  const wall=page.getByRole('region',{name:account.wallTitle});
  await expect(wall.getByText(account.wallWatchUnread,{exact:true})).toBeVisible();
  down=false;
  await wall.getByRole('button',{name:account.retry,exact:true}).click();
  await expect(wall.getByText(watch.title,{exact:true})).toBeVisible();
 });

 test(`a buyer checks earlier answers, then sends a question in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const sent=await serve(page,'buyer');
  await page.goto(`/${locale}/questions?listing=${WATCH}`);
  await expect(page.getByText(rows[1].question,{exact:true})).toBeVisible();
  const send=page.getByRole('button',{name:c.send,exact:true});
  // A question nobody asked before: the check says so and lets it be sent.
  await page.getByRole('textbox',{name:c.question}).fill('Is the clasp original?');
  await page.getByRole('button',{name:c.check,exact:true}).click();
  await expect(page.locator('[data-matches]').getByText(c.noMatch,{exact:true})).toBeVisible();
  await expect(send,'no earlier answer still allows sending').toBeEnabled();
  await page.getByRole('textbox',{name:c.question}).fill(rows[0].question);
  await expect(send,'checked against earlier answers first').toBeDisabled();
  await page.getByRole('button',{name:c.check,exact:true}).click();
  await expect(page.locator('[data-matches]').getByText(rows[0].answer!,{exact:true})).toBeVisible();
  expect(sent.filter(item=>item.key.endsWith('/suggest')).at(-1)!.body).toEqual({text:rows[0].question,page:0});
  await send.click();
  // The account's own destinations can carry the same word, so the answer is read from the page.
  await expect(page.getByRole('main').getByText(c.done,{exact:true})).toBeVisible();
  const command=sent.find(item=>item.key.endsWith('/commands'))!.body!;
  expect(command).toMatchObject({kind:'ask',watch_id:WATCH,source_revision:3,text:rows[0].question});
 });

 test(`an author who appeals a held question is told the request is saved in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,'buyer');
  const commands:Record<string,unknown>[]=[];
  // The service keeps a held question held while it records the appeal.
  await page.route(`**${api}/communications/v1/listing-questions/${WATCH}/commands`,route=>{
   const body=JSON.parse(route.request().postData()!);
   commands.push(body);
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({operation_id:body.operation_id,question_id:body.question_id,state:'held',revision:body.expected_revision+1,appealable:true})});
  });
  await page.goto(`/${locale}/questions?listing=${WATCH}`);
  await page.getByRole('textbox',{name:c.question}).fill('Call me on 70 123 456');
  await page.getByRole('button',{name:c.check,exact:true}).click();
  await page.getByRole('button',{name:c.send,exact:true}).click();
  await expect(page.getByText(c.heldTitle,{exact:true})).toBeVisible();
  await page.getByRole('textbox',{name:c.reason}).fill('That is the case number.');
  await page.getByRole('button',{name:c.appeal,exact:true}).click();
  await expect(page.getByRole('main').getByText(c.done,{exact:true})).toBeVisible();
  await expect(page.getByText(c.heldTitle,{exact:true}),'not told again that it was not published').toHaveCount(0);
  expect(commands).toHaveLength(2);
  expect(commands[1],'the appeal names the held question as the receipt stated it').toMatchObject({kind:'appeal',question_id:commands[0].question_id,expected_revision:1,text:'That is the case number.'});
 });

 test(`the seller answers and is offered no ask form in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  const sent=await serve(page,'seller');
  await page.goto(`/${locale}/questions?listing=${WATCH}`);
  await expect(page.getByRole('button',{name:c.actions,exact:true})).toHaveCount(rows.length);
  await expect(page.getByRole('textbox',{name:c.question}),'no ask form').toHaveCount(0);
  await page.getByRole('button',{name:c.actions,exact:true}).nth(1).click();
  const dialog=page.getByRole('dialog');
  await dialog.getByRole('textbox',{name:c.answer,exact:true}).fill('Serviced last spring.');
  await dialog.getByRole('button',{name:c.answerSend,exact:true}).click();
  await expect(page.getByText(c.done,{exact:true})).toBeVisible();
  expect(sent.find(item=>item.key.endsWith('/commands'))!.body).toMatchObject({kind:'answer',question_id:rows[1].id,expected_revision:rows[1].revision,text:'Serviced last spring.'});
 });

 test(`a watch that cannot be bought still opens its questions in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  // The same page for an available watch does show a selling block, so its absence below means something.
  await serve(page,'guest');
  await page.goto(`/${locale}/watches/${WATCH}`);
  await expect(page.locator('.checkout-slot').first()).toBeVisible();
  await expect(page.locator('.discovery-offer-slot:not([data-watch-ask])'),'and its offer block').toBeVisible();
  await page.unrouteAll({behavior:'wait'});
  await serve(page,'guest',{...watch,sale_state:'reserved'});
  await page.goto(`/${locale}/watches/${WATCH}`);
  const ask=page.locator('[data-watch-ask]').getByRole('link',{name:c.ask,exact:true});
  await expect(ask).toHaveAttribute('href',`/${locale}/questions?listing=${WATCH}`);
  await expect(page.getByText((locale==='ar'?discoveryAr:discoveryEn).slotLoading),'every block has arrived').toHaveCount(0);
  await expect(page.locator('.discovery-offer-slot:not([data-watch-ask]), .checkout-slot'),'no selling block').toHaveCount(0);
  await ask.click();
  await expect(page.getByRole('region',{name:account.wallTitle}).getByText(watch.title,{exact:true}),'the wall names the reserved watch').toBeVisible();
 });

 test(`questions without a chosen watch point to the watches in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serve(page,'guest');
  await page.goto(`/${locale}/questions`);
  await expect(page.getByText(c.pick,{exact:true})).toBeVisible();
  await expect(page.getByRole('main').getByRole('link',{name:c.browse,exact:true})).toHaveAttribute('href',`/${locale}/watches`);
  await expect(page.getByRole('main').getByRole('textbox')).toHaveCount(0);
 });
}

const SIZES=[{width:1440,height:1700},{width:390,height:2600}];
for(const locale of ['en','ar'] as const)for(const size of SIZES){
 test(`questions pictures in ${locale} at ${size.width}`,async({page,context,baseURL})=>{
  const account=locale==='ar'?accountAr:accountEn;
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
  await expect(page.getByRole('region',{name:account.wallTitle}).getByText(watch.title,{exact:true})).toBeVisible();
  await picture('questions-guest');
  for(const who of ['buyer','seller'] as const){
   await page.unrouteAll({behavior:'wait'});
   await serve(page,who);
   await openAtRest(page,`/${locale}/questions?listing=${WATCH}`);
   await expect(page.getByText(rows[1].question,{exact:true})).toBeVisible();
   await expect(page.getByRole('main').getByText(watch.title,{exact:true}),'the page names the watch').toBeVisible();
   await picture(`questions-${who}`);
  }
 });
}
