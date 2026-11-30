import {createHash} from 'node:crypto';
import {expect,test,type Page} from '@playwright/test';
import {BUYER,OPERATOR,serveOperations} from '../fixtures/operations';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import {wrappedChoices} from '../helpers/choice-rows';
import {shot} from '../visual/shot';

/**
 * FE-93: an assigned expert finds their own inspections as a list, with nothing
 * to type to find them, adds evidence, records a result and reads what follows
 * from it. Anyone else is told in plain words and offered one next step.
 */

const COPY={
 en:{title:'Independent watch inspection',signIn:'Sign in to inspect',denied:'Inspections are for assigned experts',verify:'Check private sellers',browse:'Browse watches',
  open:'Open inspection',waiting:'Inspection opens after you sign the custody receipt.',returned:'The watch has left your custody, so no inspection can be recorded.',
  watch:'Watch',noFiles:'No evidence uploaded yet.',file:'Choose a photo or document',upload:'Upload evidence',uploaded:'Evidence uploaded',download:'Download file 1',
  unconfirmed:'The upload was not confirmed. Choose Upload evidence again; the same file is not stored twice.',
  checks:['Watch identity','Movement','Case and condition','Provenance and disclosures'],passed:'Passed',inconclusive:'Inconclusive',reason:'What you found and why',
  confirm:'I examined this watch and the uploaded evidence',submit:'Record inspection result',saved:'Inspection result recorded',outcome:'Outcome',held:'Held',
  found:'The movement needs a second look.'},
 ar:{title:'الفحص المستقل للساعة',signIn:'سجّل الدخول للفحص',denied:'الفحص للخبراء المكلّفين',verify:'التحقق من البائعين',browse:'تصفّح الساعات',
  open:'فتح الفحص',waiting:'يفتح الفحص بعد توقيعك إيصال الحيازة.',returned:'خرجت الساعة من حيازتك، فلا يمكن تسجيل فحص.',
  watch:'ساعة',noFiles:'لم يُرفع أي دليل بعد.',file:'اختر صورة أو مستنداً',upload:'رفع الدليل',uploaded:'تم رفع الدليل',download:'تنزيل الملف',
  unconfirmed:'لم يتأكد الرفع. اختر رفع الدليل مرة أخرى؛ لا يُخزَّن الملف نفسه مرتين.',
  checks:['هوية الساعة','آلية الحركة','الهيكل والحالة','المصدر والإفصاحات'],passed:'اجتاز',inconclusive:'غير حاسم',reason:'ما وجدته وسبب القرار',
  confirm:'فحصت هذه الساعة والأدلة المرفوعة',submit:'تسجيل نتيجة الفحص',saved:'تم تسجيل نتيجة الفحص',outcome:'المآل',held:'معلّق',
  found:'تحتاج آلية الحركة إلى فحص ثانٍ.'},
} as const;

const id=(index:number)=>`00000009-2a4d-4e6f-8a9b-${String(index).padStart(12,'0')}`;
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWMJjQAAAABJRU5ErkJggg==','base64');
const EXPERT={...OPERATOR,principal:{...OPERATOR.principal,permissions:['private-inspection.perform']}};
const SUBJECT=id(1);

const assignment=(index:number,custody_state:string,extra:Record<string,unknown>={})=>({subject_id:id(index),order_id:id(20+index),watch_id:id(40+index),listing_id:id(90+index),watch_title:null,
 custody_state,assigned_at:'2026-11-29T09:00:00Z',state:null,revision:0,evidence_count:0,...extra});

/** The inspection service as one assigned expert sees it. */
async function serveInspections(page:Page){
 const seen={uploads:[] as Record<string,string>[],results:[] as Record<string,unknown>[]};
 let stored=false,recorded=false;
 const workspace=()=>({schema_version:'private-inspection.v1',subject_id:SUBJECT,watch_id:id(41),watch_revision:1,actor_id:EXPERT.principal.actor.subject_id,organization_id:null,
  assignment_revision:1,quote_id:id(60),quote_revision:1,policy_revision:1,source_revision:1,expected_revision:recorded?1:0,custody_receipt_id:id(61),checklist_revision:1,
  evidence_refs:stored?[id(70)]:[],current_state:recorded?'inconclusive':null});
 await page.route('**/api/web/v1/trust/v1/private-inspections/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname.split('/private-inspections/')[1],method=request.method();
  const answer=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(method==='GET'&&path==='assigned')return answer({schema_version:'private-inspection.v1',next_offset:null,items:[
   assignment(1,'with_expert',{watch_title:'Sample dive watch',state:recorded?'inconclusive':null,revision:recorded?1:0,evidence_count:stored?1:0}),
   assignment(2,'awaiting_handover'),
   assignment(3,'returned',{watch_title:'Sample field watch',state:'passed',revision:1,evidence_count:3}),
  ]});
  if(method==='GET'&&path===`${SUBJECT}/workspace`)return answer(workspace());
  if(method==='POST'&&path===`${SUBJECT}/evidence`){
   const sent=request.postDataBuffer()!;
   seen.uploads.push({...request.headers(),bytes:sent.toString('base64')});
   stored=true;
   // The first file is stored but its acknowledgement never arrives.
   if(seen.uploads.length===1)return answer({error:{code:'unavailable',request_id:'inspection-test'}},503);
   return answer({reference:id(70),sha256:createHash('sha256').update(sent).digest('hex'),size:sent.length,media_type:'image/png'});
  }
  if(method==='GET'&&path===`${SUBJECT}/evidence/${id(70)}`)return answer({content_base64:PNG.toString('base64'),media_type:'image/png'});
  if(method==='POST'&&path==='results'){
   const command=request.postDataJSON() as Record<string,unknown>;
   seen.results.push(command);recorded=true;
   return answer({operation_id:command.operation_id,state:'inconclusive',revision:1});
  }
  if(method==='GET'&&path===`${SUBJECT}/current`&&recorded)return answer({operation_id:id(80),state:'inconclusive',revision:1,recorded_at:'2026-11-29T10:00:00Z',
   buyer_handover_blocked:true,seller_payout_blocked:true,seller_charge_required:false,buyer_watch_price_refund_ready:false,refundable_watch_price_minor:0,charge_amount_minor:0,
   currency:'USD',return_blocked:true,next_review_at:'2026-12-02T10:00:00Z',pending_reason:null});
  return answer({error:{code:'unavailable',request_id:'inspection-test'}},503);
 });
 // The one assignment without a title takes its name from the public listing.
 await page.route(`**/api/web/v1/catalog/v1/discovery/watches/${id(92)}`,route=>route.fulfill({status:200,contentType:'application/json',
  body:JSON.stringify({brand:'Sample',model:'pilot watch',title:'Sample pilot watch',thumbnail:null,photos:[],price:null})}));
 return seen;
}

const fits=(page:Page)=>page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth);

for(const {locale,theme} of PREFERENCES){
 const copy=COPY[locale];

 for(const who of ['operator','buyer','guest'] as const){
  test(`inspections tell the ${who} without an assignment what to do in ${locale} ${theme}`,async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   await serveOperations(page,who==='operator'?OPERATOR:who==='buyer'?BUYER:undefined);
   await page.goto(`/${locale}/operations/inspections`);
   const main=page.locator('main');
   await expect(main.getByRole('heading',{level:1,name:copy.title})).toBeVisible();
   await expect(main.getByRole('heading',{level:2,name:who==='guest'?copy.signIn:copy.denied})).toBeVisible();
   if(who!=='guest'){
    const next=who==='operator'?{name:copy.verify,href:`/${locale}/operations/verification`}:{name:copy.browse,href:`/${locale}/watches`};
    await expect(main.getByRole('link',{name:next.name})).toHaveAttribute('href',next.href);
   }
   await expect(main.getByRole('alert')).toHaveCount(0);
   await expect(main.locator('form, input, select, textarea')).toHaveCount(0);
  });
 }

 for(const width of [1440,390] as const){
  test(`an expert inspects an assigned watch at ${width} in ${locale} ${theme}`,async({page,context,baseURL})=>{
   await page.setViewportSize({width,height:width===390?844:900});
   await chooseTheme(context,baseURL!,theme);
   await serveOperations(page,EXPERT);
   const seen=await serveInspections(page);
   await page.goto(`/${locale}/operations/inspections`);
   const main=page.locator('main'),cards=main.locator('article');

   await expect(cards).toHaveCount(3);
   await expect(cards.nth(0)).toContainText('Sample dive watch');
   await expect(cards.nth(1)).toContainText('Sample pilot watch');
   await expect(main,'no raw reference on the page').not.toContainText('00000009');
   await expect(cards.nth(1)).toContainText(copy.waiting);
   await expect(cards.nth(2)).toContainText(copy.returned);
   await expect(main.getByRole('button',{name:copy.open}),'only the watch in hand opens').toHaveCount(1);
   await expect(main.locator('input, select, textarea'),'nothing to type to find a watch').toHaveCount(0);
   expect(await fits(page)).toBe(true);
   await shot(page,`inspections-list-${locale}-${theme}-${width}`,{fullPage:true});

   await cards.nth(0).getByRole('button',{name:copy.open}).click();
   await expect(main.getByRole('heading',{level:2,name:'Sample dive watch'})).toBeVisible();
   await expect(main.getByText(copy.noFiles)).toBeVisible();
   const submit=main.getByRole('button',{name:copy.submit});
   await expect(submit).toBeDisabled();

   await main.getByLabel(copy.file).setInputFiles({name:'sample.png',mimeType:'image/png',buffer:PNG});
   await main.getByRole('button',{name:copy.upload}).click();
   await expect(main.getByText(copy.unconfirmed)).toBeVisible();
   await main.getByRole('button',{name:copy.upload}).click();
   await expect(main.getByText(copy.uploaded,{exact:true})).toBeVisible();
   const checksum=createHash('sha256').update(PNG).digest('hex');
   expect(seen.uploads).toHaveLength(2);
   for(const sent of seen.uploads)expect(sent).toMatchObject({'content-type':'image/png','x-content-sha256':checksum,bytes:PNG.toString('base64')});
   expect(seen.uploads[0]['idempotency-key']).toBeTruthy();
   expect(seen.uploads[1]['idempotency-key'],'a retry repeats the same reference').toBe(seen.uploads[0]['idempotency-key']);
   await expect(main.getByRole('button',{name:copy.download}),'one stored file').toHaveCount(1);

   for(const [index,name] of copy.checks.entries()){
    if(index===1)continue;
    const choice=main.getByRole('radiogroup',{name,exact:true}).getByRole('radio',{name:copy.passed,exact:true});
    await choice.click();
    await expect(choice).toHaveAttribute('aria-checked','true');
   }
   await expect(main.locator('select'),'choices are tabs, never a dropdown').toHaveCount(0);
   expect(await wrappedChoices(page),'no verdict breaks').toEqual([]);
   await main.getByLabel(copy.reason).fill(copy.found);
   await main.getByLabel(copy.confirm).check();
   await expect(submit).toBeEnabled();
   expect(await fits(page)).toBe(true);
   await shot(page,`inspections-findings-${locale}-${theme}-${width}`,{fullPage:true});

   await submit.click();
   await expect(main.getByText(copy.saved)).toBeVisible();
   await expect(main,'no raw reference after saving').not.toContainText('00000009');
   // The result badge is part of the heading's name.
   await expect(main.getByRole('heading',{name:new RegExp(`^${copy.outcome}`)})).toBeVisible();
   await expect(main.getByText(copy.held,{exact:true})).toHaveCount(2);
   expect(seen.results).toHaveLength(1);
   expect(seen.results[0]).toMatchObject({subject_id:SUBJECT,expected_revision:0,evidence_refs:[id(70)],result:'inconclusive',reason:copy.found,
    checklist:[{item:'identity',verdict:'passed'},{item:'movement',verdict:'inconclusive'},{item:'case',verdict:'passed'},{item:'provenance',verdict:'passed'}]});
   expect(seen.results[0]).not.toHaveProperty('current_state');
   await expect(submit,'the recorded result closes the form').toHaveCount(0);
   expect(await fits(page)).toBe(true);
   await shot(page,`inspections-outcome-${locale}-${theme}-${width}`,{fullPage:true});

   const saved=page.waitForEvent('download');
   await main.getByRole('button',{name:copy.download}).click();
   expect((await saved).suggestedFilename()).toBe('inspection-evidence-1.png');
  });
 }
}
