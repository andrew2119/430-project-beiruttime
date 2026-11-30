import {createHash} from 'node:crypto';
import {expect,test,type Page} from '@playwright/test';
import {copy} from '../../../features/disputes/copy';
import {BUYER,OPERATOR,serveOperations} from '../fixtures/operations';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import {wrappedChoices} from '../helpers/choice-rows';
import {shot} from '../visual/shot';

/**
 * Disputes: a buyer finds a paid order as a list, raises a dispute with a file,
 * and reads that the hold still waits; an assigned reviewer claims a case and
 * records a refund. A refused account is left with no private text.
 */

const id=(index:number)=>`00000008-2a4d-4e6f-8a9b-${String(index).padStart(12,'0')}`;
const ORDER=id(1),RECEIVED=id(2);
const PDF=Buffer.from('%PDF-1.7\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n');
const CHECKSUM=createHash('sha256').update(PDF).digest('hex');
const FILE={reference:id(70),sha256:CHECKSUM,size:PDF.length,media_type:'application/pdf'};
const REVIEWER={...OPERATOR,principal:{...OPERATOR.principal,permissions:['disputes.review']}};
const TIMES={received_at:'2026-11-29T09:00:00Z',closing_at:'2026-12-02T09:00:00Z'};

const choice=(subject_id:string,watch_title:string,case_state:string|null)=>({subject_id,watch_id:id(40),listing_id:null,watch_title,role:'buyer',organization_id:null,
 kind:'private_watch',principal_minor:500000,case_state,...TIMES});
const record=(state:string,revision:number,extra:Record<string,unknown>)=>({schema_version:'disputes.v1',operation_id:id(80),subject_id:ORDER,watch_id:id(40),actor_id:id(81),organization_id:null,
 expected_revision:revision-1,state,revision,pending_reason:state.endsWith('_pending')?'orders_confirmation':null,next_actor:id(82),next_action:'confirm_orders',next_review_at:'2026-12-01T09:00:00Z',
 closing_at:TIMES.closing_at,financial_operation_id:null,amount_minor:0,currency:'USD',...extra});
const context=(role:string,actions:string[],found:Record<string,unknown>|null)=>({schema_version:'disputes.v1',subject_id:ORDER,watch_id:id(40),listing_id:null,watch_title:'Sample dive watch',
 kind:'private_watch',role,source_revision:1,assignment_revision:1,reviewer_assigned:role==='reviewer',expected_revision:found?found.revision:0,principal_minor:500000,currency:'USD',...TIMES,
 waiting_reason:null,actions,case:found});

/** The dispute service as one buyer or one reviewer sees it. */
async function serveDisputes(page:Page,who:'buyer'|'reviewer'){
 const seen={uploads:[] as Record<string,string>[],commands:[] as Record<string,unknown>[],claims:0,refuse:false};
 let opened:Record<string,unknown>|null=who==='reviewer'
  ?record('responded',3,{viewer_role:'reviewer',opened_by:'buyer',reason:'The bezel arrived cracked.',evidence:[FILE],response:{reason:'It left my shop whole.',evidence:[],by:'seller',at:TIMES.received_at},decision:null})
  :null;
 await page.route('**/api/web/v1/trust/v1/disputes/**',async route=>{
  const request=route.request(),url=new URL(request.url()),path=url.pathname.split('/disputes/')[1],method=request.method();
  const answer=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  const outage=()=>answer({error:{code:'unavailable',request_id:'dispute-test'}},503);
  if(seen.refuse)return answer({error:{code:'denied',request_id:'dispute-test'}},403);
  if(method==='GET'&&path==='orders')return answer({next_offset:null,items:url.searchParams.get('role')==='buyer'
   ?[choice(ORDER,'Sample dive watch',null),choice(RECEIVED,'Sample field watch','responded')]:[]});
  if(method==='GET'&&path==='queue')return answer({schema_version:'disputes.v1',next_offset:null,items:[{subject_id:ORDER,watch_id:id(40),listing_id:null,watch_title:'Sample dive watch',role:'reviewer',
   state:'responded',revision:3,reviewer_assigned:false,amount_minor:0,principal_minor:500000,closing_at:TIMES.closing_at,updated_at:TIMES.received_at}]});
  const reading=()=>who==='reviewer'?context('reviewer',opened!.state==='responded'?['refund','release']:[],opened):context('buyer',opened?[]:['open'],opened);
  if(method==='POST'&&path===`${ORDER}/claim`){seen.claims++;return answer(reading());}
  if(method==='GET'&&path===`${ORDER}/context`)return answer(reading());
  if(method==='POST'&&path===`evidence/${ORDER}`){
   seen.uploads.push({...request.headers(),bytes:request.postDataBuffer()!.toString('base64')});
   // The first file is stored but its acknowledgement never arrives.
   return seen.uploads.length===1?outage():answer(FILE);
  }
  if(method==='GET'&&path===`evidence/${ORDER}/${FILE.reference}`)return answer({content_base64:PDF.toString('base64'),media_type:'application/pdf'});
  if(method==='POST'&&path==='commands'){
   const command=request.postDataJSON() as Record<string,unknown>;
   seen.commands.push(command);
   const state=command.kind==='refund'?'refund_pending':'hold_pending';
   const result=record(state,(command.expected_revision as number)+1,{operation_id:command.operation_id,amount_minor:command.amount_minor});
   opened={...(opened??{viewer_role:'buyer',opened_by:'buyer',reason:command.reason,evidence:command.evidence,response:null,decision:null}),...result,
    ...(command.kind==='refund'?{decision:{kind:'refund',reason:command.reason,evidence:command.evidence,at:TIMES.received_at}}:{})};
   return answer(result);
  }
  return outage();
 });
 return seen;
}

const fits=(page:Page)=>page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth);

for(const {locale,theme} of PREFERENCES){
 const t=copy[locale];

 test(`disputes ask a guest to sign in, in ${locale} ${theme}`,async({page,context,baseURL})=>{
  await chooseTheme(context,baseURL!,theme);
  await serveOperations(page);
  await page.goto(`/${locale}/disputes`);
  const main=page.locator('main');
  await expect(main.getByRole('heading',{level:1,name:t.title})).toBeVisible();
  await expect(main.getByRole('heading',{name:t.signIn})).toBeVisible();
  await expect(main.getByRole('link',{name:t.account})).toHaveAttribute('href',`/${locale}/account`);
  await expect(main.locator('form, input, select, textarea')).toHaveCount(0);
 });

 for(const width of [1440,390] as const){
  test(`a buyer raises a dispute at ${width} in ${locale} ${theme}`,async({page,context,baseURL})=>{
   await page.setViewportSize({width,height:width===390?844:900});
   await chooseTheme(context,baseURL!,theme);
   await serveOperations(page,BUYER);
   const seen=await serveDisputes(page,'buyer');
   await page.goto(`/${locale}/disputes`);
   const main=page.locator('main'),cards=main.locator('article');

   await expect(cards).toHaveCount(2);
   await expect(page.getByRole('radio',{name:t.reviewing,exact:true}),'reviewing is for reviewers').toHaveCount(0);
   await expect(main.locator('input, select, textarea'),'nothing to type to find an order').toHaveCount(0);
   const [card,title,views]=(await Promise.all([main.locator('header.hx-head'),main.getByRole('heading',{level:1}),main.getByRole('radiogroup',{name:t.views})].map(part=>part.boundingBox()))).map(box=>box!);
   expect(card.y+card.height-views.y-views.height,'the view switch keeps the bottom space of its card').toBeGreaterThanOrEqual(8);
   const startEdge=(box:typeof card)=>locale==='ar'?box.x+box.width:box.x;
   expect(Math.abs(startEdge(views)-startEdge(title)),'the view switch lines up with the title').toBeLessThanOrEqual(1);
   expect(await wrappedChoices(page),'no view name breaks').toEqual([]);
   expect(await fits(page)).toBe(true);
   await shot(page,`disputes-list-${locale}-${theme}-${width}`,{fullPage:true});

   await cards.nth(0).getByRole('button',{name:t.open}).click();
   await expect(main.getByRole('heading',{level:2,name:'Sample dive watch'})).toBeVisible();
   await main.getByLabel(t.reason).fill('The bezel arrived cracked.');
   await main.getByLabel(t.file).setInputFiles({name:'bezel.pdf',mimeType:'application/pdf',buffer:PDF});
   await expect(main.locator('select'),'choices are tabs, never a dropdown').toHaveCount(0);
   expect(await fits(page)).toBe(true);
   await shot(page,`disputes-form-${locale}-${theme}-${width}`,{fullPage:true});

   await main.getByRole('button',{name:t.send.open,exact:true}).click();
   await expect(main.getByText(t.failures.unavailable)).toBeVisible();
   expect(seen.commands,'nothing is recorded before the file is confirmed').toHaveLength(0);
   await main.getByRole('button',{name:t.retry}).click();
   await expect(main.getByRole('heading',{name:t.states.hold_pending})).toBeVisible();
   await expect(main.getByText(t.pending)).toBeVisible();
   expect(seen.uploads).toHaveLength(2);
   for(const sent of seen.uploads)expect(sent).toMatchObject({'content-type':'application/pdf','x-content-sha256':CHECKSUM,bytes:PDF.toString('base64')});
   expect(seen.uploads[0]['idempotency-key']).toBeTruthy();
   expect(seen.uploads[1]['idempotency-key'],'a retry repeats the same reference').toBe(seen.uploads[0]['idempotency-key']);
   expect(seen.commands).toHaveLength(1);
   expect(seen.commands[0]).toMatchObject({operation_id:seen.uploads[0]['idempotency-key'],subject_id:ORDER,kind:'open',expected_revision:0,evidence:[FILE],amount_minor:0});
   expect(await fits(page)).toBe(true);
   await shot(page,`disputes-held-${locale}-${theme}-${width}`,{fullPage:true});

   const saved=page.waitForEvent('download');
   await main.getByRole('button',{name:t.download}).click();
   expect((await saved).suggestedFilename()).toBe('dispute-file-1.pdf');

   seen.refuse=true;
   await main.getByRole('button',{name:t.check}).click();
   await expect(main.getByRole('heading',{name:t.denied})).toBeVisible();
   await expect(main.getByText('The bezel arrived cracked.')).toHaveCount(0);
  });

  test(`a reviewer claims a case and records a refund at ${width} in ${locale} ${theme}`,async({page,context,baseURL})=>{
   await page.setViewportSize({width,height:width===390?844:900});
   await chooseTheme(context,baseURL!,theme);
   await serveOperations(page,REVIEWER);
   const seen=await serveDisputes(page,'reviewer');
   await page.goto(`/${locale}/disputes`);
   const main=page.locator('main');

   await page.getByRole('radio',{name:t.reviewing,exact:true}).click();
   await main.getByRole('button',{name:t.claim}).click();
   await expect(main.getByText('It left my shop whole.')).toBeVisible();
   expect(seen.claims).toBe(1);
   await main.getByLabel(t.amount).fill('٤٠٠');
   await main.getByLabel(t.reason).fill('The file shows the crack on arrival.');
   const decisions=main.getByRole('radiogroup',{name:t.action});
   for(const name of [t.actions.refund,t.actions.release])await expect(decisions.getByRole('radio',{name,exact:true}),'both decisions are offered').toBeVisible();
   expect(await wrappedChoices(page),'no view or action name breaks').toEqual([]);
   await expect(main.locator('select'),'choices are tabs, never a dropdown').toHaveCount(0);
   expect(await fits(page)).toBe(true);
   await shot(page,`disputes-review-${locale}-${theme}-${width}`,{fullPage:true});
   await main.getByRole('button',{name:t.send.refund,exact:true}).click();
   await expect(main.getByRole('heading',{name:t.states.refund_pending})).toBeVisible();
   expect(seen.commands).toHaveLength(1);
   expect(seen.commands[0]).toMatchObject({kind:'refund',expected_revision:3,amount_minor:40000,evidence:[]});
   expect(await fits(page)).toBe(true);
   await shot(page,`disputes-decision-${locale}-${theme}-${width}`,{fullPage:true});
  });
 }
}
