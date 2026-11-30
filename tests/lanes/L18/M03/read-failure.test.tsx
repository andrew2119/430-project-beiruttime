import { beforeEach, expect, it, vi } from 'vitest';
import { isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const state=vi.hoisted(()=>({values:[] as unknown[],index:0,locale:'en',buttons:[] as {children?:unknown;onClick?:()=>Promise<void>|void}[],nodes:[] as Record<string,unknown>[],read:vi.fn(),page:undefined as unknown}));
vi.mock('react',async original=>({...await original<typeof import('react')>(),useMemo:(factory:()=>unknown)=>factory(),useRef:()=>({current:false}),useEffect:()=>{},useState:(initial:unknown)=>{
 const index=state.index++;
 if(!(index in state.values))state.values[index]=initial;
 return [state.values[index],(value:unknown)=>{state.values[index]=value;}];
}}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>state.locale}));
vi.mock('@/features/identity/session',()=>({authenticatedRequest:state.read,useSession:()=>null,signInHref:()=>'/account'}));
vi.mock('@/lib/api/client',async original=>({...await original<typeof import('../../../../web/lib/api/client')>(),request:state.read}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:()=>({data:state.page??{items:[],total:0,can_ask:true,can_moderate:true,assigned_question_ids:['q'],unlisted:[{id:'q',question:'Question'}]},refetch:vi.fn()})}));
import { ApiError } from '../../../../web/lib/api/client';
import { Questions } from '../../../../web/features/listing-questions/view';
import { copy } from '../../../../web/features/listing-questions/copy';
function render(){state.index=0;state.buttons=[];state.nodes=[];const tree=Questions({listing:'listing',signedIn:true});
 function visit(node:unknown){if(Array.isArray(node)){node.forEach(visit);return;}if(isValidElement<{children?:unknown;onClick?:()=>void}>(node)){state.nodes.push(node.props as Record<string,unknown>);if(node.props.onClick)state.buttons.push(node.props);visit(node.props.children);}}
 visit(tree);return renderToStaticMarkup(tree);}
async function press(label:string){const button=state.buttons.find(button=>button.children===label);if(!button)throw new Error(JSON.stringify(state.buttons.map(item=>item.children)));button.onClick!();await new Promise(resolve=>setTimeout(resolve,0));}
/** Types a question into the ask form, as a buyer does before the Check button works. */
function typeQuestion(label:string=copy.en.question){
 render();(state.nodes.find(props=>props.label===label) as {onValueChange:(value:string)=>void}).onValueChange('Is the bracelet original?');
}
/** Types a question and checks earlier answers, as the page requires, then sends it into a lost response. */
async function askQuestion(){
 typeQuestion();
 state.read.mockResolvedValueOnce({items:[],total:0,page:0});
 render();await press(copy.en.check);
 state.read.mockClear();state.read.mockRejectedValueOnce(new Error('Lost response'));
 render();await press(copy.en.send);
}
beforeEach(()=>{state.values=[];state.index=0;state.page=undefined;state.read.mockReset();});
for(const locale of ['en','ar'] as const)for(const kind of ['suggest','review'] as const){
 for(const failure of ['timeout','503','403','401'] as const)it(`${kind} distinguishes ${failure} in ${locale}`,async()=>{
  state.locale=locale;const c=copy[locale];
  state.read.mockRejectedValueOnce(failure==='timeout'?new Error('timeout'):new ApiError(Number(failure),'read_error',''));
  if(kind==='suggest')typeQuestion(c.question);
  render();await press(kind==='suggest'?c.check:c.review);
  const html=render();
  if(failure==='401'||failure==='403'){
   expect(html).toContain(c.denied);expect(html).not.toContain(c.readRecovery);
  }else{
   expect(html).toContain(c.unavailable);expect(html).toContain(c.readRecovery);expect(html).not.toContain(c.denied);
   state.read.mockResolvedValueOnce(kind==='suggest'?{items:[],total:0,page:0}:{id:'q',question:'Question',reports:[],appeals:[]});
   await press(c.retry);expect(state.read).toHaveBeenCalledTimes(2);
   expect(state.read.mock.calls[1]).toEqual(state.read.mock.calls[0]);
   expect(render()).not.toContain(c.readRecovery);
  }
 });
}

it('keeps all matching answers reachable with the server total',async()=>{
 state.locale='en';
 const rows=Array.from({length:20},(_,i)=>({id:`match-${i}`,question:`Matching question ${i}`,answer:'Yes',seller:'seller',revision:2}));
 state.read.mockResolvedValueOnce({items:rows,total:21,page:0});
 typeQuestion();render();await press(copy.en.check);
 expect(render()).toContain('Total questions: 21');
 state.read.mockResolvedValueOnce({items:[{...rows[0],id:'match-20',question:'Last matching answer'}],total:21,page:1});
 const next=state.buttons.filter(button=>button.children===copy.en.next).at(-1);
 await next!.onClick!();
 const html=render();
 expect(html).toContain('Last matching answer');
 expect(JSON.parse(state.read.mock.calls[1][1].body)).toEqual({text:'Is the bracelet original?',page:1});
 expect(state.read.mock.calls.every(call=>call[0].endsWith('/suggest'))).toBe(true);
});

it('pages private reports and appeals independently with server totals',async()=>{
 state.locale='en';
 const first={id:'q',question:'Question',revision:43,reports:[{reason:'Recent report',created_at:''}],appeals:[{reason:'Recent appeal',created_at:''}],reports_total:21,appeals_total:21,reports_page:0,appeals_page:0};
 state.read.mockResolvedValueOnce(first);
 render();await press(copy.en.review);
 render();
 expect(state.values).toContainEqual(first);
 const reportNext=state.buttons.filter(button=>button.children===copy.en.next).at(-2);
 state.read.mockResolvedValueOnce({...first,reports_page:1,reports:[{reason:'Oldest report',created_at:''}]});
 await reportNext!.onClick!();await new Promise(resolve=>setTimeout(resolve,0));
 render();expect(state.values).toContainEqual(expect.objectContaining({reports_page:1,reports:[{reason:'Oldest report',created_at:''}]}));
 expect(state.read.mock.calls[1][0]).toContain('reports_page=1&appeals_page=0');
 const appealNext=state.buttons.filter(button=>button.children===copy.en.next).at(-1);
 state.read.mockResolvedValueOnce({...first,reports_page:1,appeals_page:1,appeals:[{reason:'Oldest appeal',created_at:''}]});
 await appealNext!.onClick!();await new Promise(resolve=>setTimeout(resolve,0));
 render();expect(state.values).toContainEqual(expect.objectContaining({appeals_page:1,appeals:[{reason:'Oldest appeal',created_at:''}]}));
 expect(state.read.mock.calls[2][0]).toContain('reports_page=1&appeals_page=1');
 expect(state.read.mock.calls.every(call=>call[0].includes('/review/'))).toBe(true);
});

for(const failure of [403,503])it(`clears private content when a review page fails with ${failure}`,async()=>{
 state.locale='en';
 const privateRow={id:'q',question:'Restricted question',answer:'Restricted answer',revision:3,reports:[],appeals:[],reports_total:21,appeals_total:0,reports_page:0,appeals_page:0};
 state.read.mockResolvedValueOnce(privateRow);
 render();await press(copy.en.review);render();
 expect(state.values.filter(value=>value===privateRow)).toHaveLength(2);
 state.read.mockRejectedValueOnce(new ApiError(failure,'read_error',''));
 const next=state.buttons.filter(button=>button.children===copy.en.next).at(-2);
 await next!.onClick!();await new Promise(resolve=>setTimeout(resolve,0));
 render();expect(state.values).not.toContainEqual(privateRow);
});

for(const denial of [401,403,409])it(`retains an uncertain command through ${denial} and reconciles before replacement`,async()=>{
 state.locale='en';
 await askQuestion();
 render();
 const command=state.values.find(value=>value!==null&&typeof value==='object'&&'operation_id' in value) as {operation_id:string;question_id:string};
 expect(command).toBeDefined();
 state.read.mockRejectedValueOnce(new ApiError(denial,'access_error',''));
 await press(copy.en.retry);render();
 expect(state.values).toContain(command);
 expect(state.read.mock.calls[1][0]).toContain(`/operations/${command.operation_id}`);
 const receipt={...command,state:'published',revision:1};
 state.read.mockResolvedValueOnce(receipt);
 await press(copy.en.retry);render();
 expect(state.values).not.toContain(command);
 expect(render()).toContain(copy.en.done);
 expect(state.buttons.map(button=>button.children)).not.toContain(copy.en.retry);
 expect(state.read.mock.calls).toHaveLength(3);
 expect(state.read.mock.calls[2]).toEqual(state.read.mock.calls[1]);
 expect(state.read.mock.calls.filter(call=>call[0].endsWith('/commands'))).toHaveLength(1);
});

it('replays the exact uncertain command when lookup has no receipt',async()=>{
 state.locale='en';await askQuestion();render();
 state.read.mockResolvedValueOnce({state:'pending'}).mockRejectedValueOnce(new ApiError(403,'denied',''));
 await press(copy.en.retry);render();
 expect(state.read.mock.calls[2]).toEqual(state.read.mock.calls[0]);
 const command=JSON.parse(state.read.mock.calls[0][1].body);
 expect(state.values).toContainEqual(command);
});

for(const locale of ['en','ar'] as const)it(`keeps a refused answer and its reason open so the seller can rewrite it in ${locale}`,async()=>{
 state.locale=locale;const c=copy[locale];
 const row={id:'q',question:'Is the bracelet original?',answer:null,seller:'seller',revision:1};
 state.page={items:[row],total:1,page:0,watch_id:'watch',source_revision:3,can_ask:false,can_answer:true,can_moderate:false,assigned_question_ids:[],unlisted:[]};
 const field=()=>state.nodes.find(props=>props.label===c.answer) as {value:string;onValueChange:(value:string)=>void};
 render();await press(c.actions);render();
 field().onValueChange('Call me on +961 70 123 456');render();
 state.read.mockRejectedValueOnce(new ApiError(422,'answer_refused',''));
 await press(c.answerSend);const html=render();
 expect(state.values).toContain(row);
 expect(field().value).toBe('Call me on +961 70 123 456');
 expect(state.nodes).toContainEqual(expect.objectContaining({kind:'error',title:c.refused,body:c.refusedBody}));
 expect(html).not.toContain(c.denied);
 field().onValueChange('Yes, with its box.');render();
 state.read.mockResolvedValueOnce({operation_id:'answer',question_id:'q',state:'published',revision:2});
 await press(c.answerSend);render();
 const sent=state.read.mock.calls.filter(call=>call[0].endsWith('/commands')).map(call=>JSON.parse(call[1].body));
 expect(sent.map(body=>[body.kind,body.question_id,body.expected_revision,body.text])).toEqual([['answer','q',1,'Call me on +961 70 123 456'],['answer','q',1,'Yes, with its box.']]);
 expect(sent[1].operation_id).not.toBe(sent[0].operation_id);
 expect(state.nodes).not.toContainEqual(expect.objectContaining({title:c.refused}));
});

for(const locale of ['en','ar'] as const)it(`reopens a refused answer with its text when the refusal comes on a retry in ${locale}`,async()=>{
 state.locale=locale;const c=copy[locale];
 const row={id:'q',question:'Is the bracelet original?',answer:null,seller:'seller',revision:1};
 state.page={items:[row],total:1,page:0,watch_id:'watch',source_revision:3,can_answer:true,can_moderate:false,assigned_question_ids:[]};
 const field=()=>state.nodes.find(props=>props.label===c.answer) as {value:string;disabled:boolean;onValueChange:(value:string)=>void};
 render();await press(c.actions);render();
 field().onValueChange('Call me on +961 70 123 456');render();
 state.read.mockRejectedValueOnce(new Error('Lost response'));
 await press(c.answerSend);render();
 expect(state.values).not.toContain(row);
 state.read.mockResolvedValueOnce({state:'pending'}).mockRejectedValueOnce(new ApiError(422,'answer_refused',''));
 await press(c.retry);render();
 expect(state.values).toContain(row);
 expect(field()).toMatchObject({value:'Call me on +961 70 123 456',disabled:false});
 expect(state.nodes).toContainEqual(expect.objectContaining({kind:'error',title:locale==='en'?'Answer not sent':'لم تُرسل الإجابة'}));
 field().onValueChange('Yes, with its box.');render();
 state.read.mockResolvedValueOnce({operation_id:'answer',question_id:'q',state:'published',revision:2});
 await press(c.answerSend);render();
 const sent=state.read.mock.calls.filter(call=>call[0].endsWith('/commands')).map(call=>JSON.parse(call[1].body));
 expect(sent).toHaveLength(3);
 expect(sent[1]).toEqual(sent[0]);
 expect(sent[2]).toMatchObject({kind:'answer',question_id:'q',text:'Yes, with its box.'});
 expect(sent[2].operation_id).not.toBe(sent[0].operation_id);
});

for(const [locale,label] of [['en','Questions not shown to others'],['ar','أسئلة غير ظاهرة للآخرين']] as const)it(`opens any question from the paged list of questions not shown to others in ${locale}`,async()=>{
 state.locale=locale;const c=copy[locale];
 state.page={items:[],total:0,page:0,can_moderate:true,assigned_question_ids:Array.from({length:25},(_,index)=>`held-${index}`),unlisted:Array.from({length:25},(_,index)=>({id:`held-${index}`,question:`Held question [${index}]`}))};
 type Press={children?:unknown;disabled?:boolean;onClick?:()=>void};
 const opens=()=>(state.buttons as Press[]).filter(button=>button.children===c.review);
 const shown=()=>[...render().matchAll(/Held question \[(\d+)\]/g)].map(found=>Number(found[1]));
 const next=()=>(state.buttons as Press[]).filter(button=>button.children===c.next&&!button.disabled);
 expect(render()).toContain(label);
 expect(shown()).toEqual(Array.from({length:20},(_,index)=>index));
 expect(next()).toHaveLength(1);
 next()[0].onClick!();
 expect(shown()).toEqual([20,21,22,23,24]);
 expect(next()).toHaveLength(0);
 const review={id:'held-20',question:'Held question [20] in full, past the excerpt: call me',answer:null,seller:'seller',revision:1,reports:[],appeals:[],reports_total:40,appeals_total:0,reports_page:0,appeals_page:0};
 state.read.mockResolvedValue(review);
 opens()[0].onClick!();await new Promise(resolve=>setTimeout(resolve,0));render();
 expect(state.values).toContain(review);
 // The review dialog is open under its title and shows the question in full, not the excerpt.
 expect(state.nodes).toContainEqual(expect.objectContaining({open:true}));
 expect(state.nodes).toContainEqual(expect.objectContaining({title:c.reviewTitle}));
 expect(state.nodes).toContainEqual(expect.objectContaining({children:review.question}));
 expect(next()).toHaveLength(1);
 next()[0].onClick!();await new Promise(resolve=>setTimeout(resolve,0));
 expect(state.read.mock.calls.map(call=>String(call[0]).split('/review/')[1])).toEqual(['held-20?reports_page=0&appeals_page=0','held-20?reports_page=1&appeals_page=0']);
});

for(const [locale,said] of [['en','Not published: questions and answers cannot include phone numbers, email addresses, links or ID details.'],['ar','لم يُنشر: لا يمكن أن تتضمن الأسئلة والأجوبة أرقام هواتف أو عناوين بريد إلكتروني أو روابط أو بيانات هوية.']] as const)it(`says a question held on sending was not published in ${locale}`,async()=>{
 state.locale=locale;const c=copy[locale];
 typeQuestion(c.question);
 state.read.mockResolvedValueOnce({items:[],total:0,page:0});
 render();await press(c.check);
 expect(render()).not.toContain(said);
 state.read.mockResolvedValueOnce({operation_id:'ask',question_id:'new',state:'held',revision:1});
 render();await press(c.send);
 expect(render()).toContain(said);
});
