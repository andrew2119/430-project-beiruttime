import {beforeEach,expect,it,vi} from 'vitest';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import type {ReactElement} from 'react';

const hooks=vi.hoisted(()=>({values:[] as unknown[],cursor:0,locale:'en',sessionState:'authenticated',owner:'owner' as string|undefined,refresh:vi.fn(),request:vi.fn(),factor:vi.fn(),
 read:{data:undefined as unknown,error:null as unknown,isError:false,refetch:vi.fn()}}));
vi.mock('react',async original=>({...await original<typeof import('react')>(),
 useState:(initial:unknown)=>{const index=hooks.cursor++;if(!(index in hooks.values))hooks.values[index]=initial;return [hooks.values[index],(value:unknown)=>{hooks.values[index]=value;}];},
 useRef:(initial:unknown)=>{const index=hooks.cursor++;if(!(index in hooks.values))hooks.values[index]={current:initial};return hooks.values[index];},
 useEffect:()=>{},
}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>hooks.locale}));
vi.mock('@/features/identity/session',()=>({useSession:()=>hooks.owner?{access_fingerprint:hooks.owner,principal:{actor:{subject_id:'subject',organization_id:null}}}:null,useSessionState:()=>hooks.sessionState,refreshSession:hooks.refresh,signInHref:(_next:string,locale:string)=>`/${locale}/account`,authenticatedRequest:hooks.request}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:()=>hooks.read}));
vi.mock('@/shell/foundation/page',()=>({PageBody:'main',PageFrame:'article',PageHeader:'header'}));
vi.mock('@beirut-time/ui/foundation',()=>({Button:'button',ButtonLink:'a',Card:'section',Input:'input',Radio:'radio',State:'output',Verbatim:'bdi'}));
vi.mock('@/features/two-factor/step-up',()=>({SensitiveProofForm:'proof-form'}));
vi.mock('@/features/two-factor/transport',()=>({factorStatus:hooks.factor}));
import RecipientPage,{RecipientAccount} from '../../../../web/features/payout-recipients/page';
import {ApiError} from '../../../../web/lib/api/client';

type Node=ReactElement<{children?:Node|Node[];[key:string]:unknown}>;
const root='/api/web/v1/orders/v1/payout-recipients';
function render(){
 hooks.cursor=0;
 const page=RecipientPage() as Node;
 const account=nodes(page).find(node=>node.type===RecipientAccount)!;
 const form=(account.type as (props:typeof account.props)=>Node)(account.props);
 return {type:'page',props:{children:[page,(form.type as (props:typeof form.props)=>Node)(form.props)]}} as unknown as Node;
}
function nodes(node:Node):Node[]{
 if(!node||typeof node!=='object')return [];
 return [node,...[node.props?.children].flat(Infinity).flatMap(child=>nodes(child as Node))];
}
const flush=async()=>{for(let step=0;step<4;step++)await new Promise(resolve=>setTimeout(resolve,0));};
const find=(tree:Node,test:(node:Node)=>boolean)=>nodes(tree).find(test);
const reference=(tree:Node)=>find(tree,node=>node.props.id==='recipient-reference');
const button=(tree:Node,text:string)=>find(tree,node=>node.type==='button'&&node.props.children===text);
const alert=(tree:Node)=>find(tree,node=>node.props.role==='alert')?.props.children;
const status=(tree:Node)=>find(tree,node=>node.type==='output');
function enter(tree:Node,value:string){(reference(tree)!.props.onValueChange as (value:string)=>void)(value);}
function choose(tree:Node,method:string){(find(tree,node=>node.type==='radio'&&node.props.value===method)!.props.onCheckedChange as (checked:boolean)=>void)(true);}
async function proceed(){(find(render(),node=>node.type==='form')!.props.onSubmit as (event:unknown)=>void)({preventDefault(){}});await flush();}
async function prove(proof_id:string){(find(render(),node=>node.type==='proof-form')!.props.onProof as (proof:unknown)=>void)({proof_id,expires_at:'2026-11-29T12:05:00Z',revision:4});await flush();}
const proofForm=(tree:Node)=>find(tree,node=>node.type==='proof-form');
const base={schema_version:1,subject_id:'subject',organization_id:null};
const posted=()=>hooks.request.mock.calls.filter(([,options])=>options?.method==='POST');
function record(operation:string,method:string,value:string){return createHash('sha256').update(['payout-recipient.v1',operation,'subject','-',method,value].join('\n')).digest('hex');}
beforeEach(()=>{
 hooks.values=[];hooks.cursor=0;hooks.locale='en';hooks.owner='owner';hooks.sessionState='authenticated';
 hooks.refresh.mockReset();hooks.refresh.mockResolvedValue(null);hooks.request.mockReset();
 hooks.factor.mockReset();hooks.factor.mockResolvedValue({schema_version:1,revision:3,state:'enabled'});
 hooks.read={data:{...base,state:'succeeded',revision:0,operation_id:null},error:null,isError:false,refetch:vi.fn()};
});

it('a good change asks for the password and a fresh code first, then shows the new recipient',async()=>{
 let tree=render();
 expect(status(tree)?.props.title).toBe('No recipient saved');
 enter(tree,'synthetic_Ab_1');choose(render(),'omt');
 await proceed();
 expect(hooks.factor).toHaveBeenCalledWith('owner');
 expect(hooks.request).not.toHaveBeenCalled();
 tree=render();
 const scope=proofForm(tree)!.props.scope as {record_id:string};
 expect(scope).toMatchObject({action:'seller_payout',record_revision:0,organization_id:null,factor_revision:3});
 hooks.request.mockImplementationOnce(async (_path,options)=>({...base,state:'succeeded',revision:1,recipient_version:1,expected_revision:0,method:'omt',reference:'synthetic_Ab_1',operation_id:JSON.parse(options.body).operation_id}));
 await prove('proof_0123456789abcdef');
 const [path,options]=hooks.request.mock.calls[0];
 const body=JSON.parse(options.body);
 expect(path).toBe(root);
 expect(body).toEqual({schema_version:1,operation_id:body.operation_id,subject_id:'subject',organization_id:null,expected_revision:0,method:'omt',reference:'synthetic_Ab_1',proof_id:'proof_0123456789abcdef'});
 // The proof was asked for exactly this change.
 expect(scope.record_id).toBe(record(body.operation_id,'omt','synthetic_Ab_1'));
 tree=render();
 expect(status(tree)?.props.title).toBe('Recipient saved');
 expect(status(tree)?.props.body).toBe('Current recipient: OMT Pay · synthetic_Ab_1');
 expect(proofForm(tree)).toBeUndefined();
 expect(reference(tree)?.props.value).toBe('');
 expect(hooks.read.refetch).toHaveBeenCalledTimes(1);
 hooks.locale='ar';
 expect(status(render())?.props.body).toBe('المستلم الحالي: أو إم تي باي · synthetic_Ab_1');
});

it('a newer or denied read replaces the answer the page saved itself',async()=>{
 enter(render(),'synthetic_mine');choose(render(),'omt');await proceed();render();
 hooks.request.mockImplementationOnce(async (_path,options)=>({...base,state:'succeeded',revision:1,recipient_version:1,expected_revision:0,method:'omt',reference:'synthetic_mine',operation_id:JSON.parse(options.body).operation_id}));
 await prove('proof_0123456789abcdef');
 // The first read is older, so the saved answer stays until a read catches up.
 expect(status(render())?.props.body).toBe('Current recipient: OMT Pay · synthetic_mine');
 hooks.read={...hooks.read,data:{...base,state:'succeeded',revision:2,operation_id:null,method:'bank',reference:'synthetic_other_tab'}};
 expect(status(render())?.props.body).toBe('Current recipient: Bank · synthetic_other_tab');
 hooks.read={...hooks.read,data:{...base,state:'denied',code:'access_denied',revision:0,operation_id:null}};
 const tree=render();
 expect(status(tree)?.props.title).toBe('Only a private seller can manage their own payout recipient');
 expect(find(tree,node=>node.type==='form')).toBeUndefined();
});

it('without a second factor the page links to account security and sends nothing',async()=>{
 hooks.factor.mockResolvedValueOnce({schema_version:1,revision:0,state:'empty'});
 enter(render(),'synthetic_one');await proceed();
 const tree=render();
 expect(alert(tree)).toBe('Set up a second factor before changing your payout recipient.');
 expect(find(tree,node=>node.type==='a')?.props.href).toBe('/en/account/security');
 expect(proofForm(tree)).toBeUndefined();
 expect(hooks.request).not.toHaveBeenCalled();
 hooks.factor.mockRejectedValueOnce(new Error('unavailable'));
 await proceed();
 expect(alert(render())).toBe('Verification is unavailable right now. No change was made.');
 expect(hooks.request).not.toHaveBeenCalled();
});

it('a refused code returns to the details and asks for a fresh code, keeping the draft',async()=>{
 enter(render(),'synthetic_one');choose(render(),'whish');await proceed();
 hooks.request.mockImplementationOnce(async (_path,options)=>({...base,state:'denied',code:'verification_required',revision:0,operation_id:JSON.parse(options.body).operation_id}));
 await prove('proof_used_0123456789');
 let tree=render();
 expect(alert(tree)).toBe('The code was not accepted for this change. Continue to verification again with a fresh code.');
 expect(proofForm(tree)).toBeUndefined();
 expect(reference(tree)?.props.value).toBe('synthetic_one');
 expect(find(tree,node=>node.type==='radio'&&node.props.value==='whish')?.props.checked).toBe(true);
 // Starting again asks for the factor state again and binds a new operation.
 await proceed();
 expect(hooks.factor).toHaveBeenCalledTimes(2);
 hooks.request.mockImplementationOnce(async (_path,options)=>({...base,state:'succeeded',revision:1,expected_revision:0,method:'whish',reference:'synthetic_one',operation_id:JSON.parse(options.body).operation_id}));
 await prove('proof_fresh_0123456789');
 const [first,second]=posted().map(([,options])=>JSON.parse(options.body));
 expect(second.operation_id).not.toBe(first.operation_id);
 expect(second.proof_id).toBe('proof_fresh_0123456789');
 tree=render();
 expect(status(tree)?.props.body).toBe('Current recipient: Whish Money · synthetic_one');
});

it('an uncertain answer keeps the exact change and checks it again before sending the same body',async()=>{
 enter(render(),'synthetic_one');await proceed();
 hooks.request.mockRejectedValueOnce(new Error('timeout'));
 await prove('proof_0123456789abcdef');
 let tree=render();
 const body=hooks.request.mock.calls[0][1].body;
 const operation=JSON.parse(body).operation_id;
 expect(status(tree)?.props.title).toBe('Change not confirmed yet');
 expect(proofForm(tree)).toBeUndefined();
 expect(button(tree,'Change details')?.props.disabled).toBe(true);
 hooks.locale='ar';tree=render();
 expect(status(tree)?.props.title).toBe('لم يتم تأكيد التغيير بعد');
 hooks.request.mockResolvedValueOnce({...base,state:'pending',pending_reason:'operation_unknown',revision:0,operation_id:operation})
  .mockResolvedValueOnce({...base,state:'succeeded',revision:1,expected_revision:0,method:'bank',reference:'synthetic_one',operation_id:operation});
 (button(tree,'تحقّق من هذا التغيير مجدداً')!.props.onClick as ()=>void)();await flush();
 expect(hooks.request.mock.calls[1][0]).toBe(`${root}/operations/${operation}`);
 expect(hooks.request.mock.calls[1][1].method).toBeUndefined();
 expect(hooks.request.mock.calls[2][1]).toMatchObject({method:'POST',body});
 expect(status(render())?.props.body).toBe('المستلم الحالي: بنك · synthetic_one');
});

it('keeps the draft across a language change and sends nothing until the reference is valid',async()=>{
 enter(render(),'not-a-test-reference');
 expect(button(render(),'Continue to verification')?.props.disabled).toBe(true);
 enter(render(),'synthetic_Ab_1');choose(render(),'omt');
 hooks.locale='ar';const tree=render();
 expect(reference(tree)?.props.value).toBe('synthetic_Ab_1');
 expect(find(tree,node=>node.type==='radio'&&node.props.value==='omt')?.props.checked).toBe(true);
 expect(button(tree,'متابعة إلى التحقق')?.props.disabled).toBe(false);
 expect(hooks.request).not.toHaveBeenCalled();
});

it.each([
 ['stale_revision','Your recipient changed since this page loaded. Reload it, then try again.'],
 ['try_later','Too many attempts. Wait five minutes, then try again.'],
 ['operation_conflict','The code was not accepted for this change. Continue to verification again with a fresh code.'],
])('a %s refusal returns to the details with plain wording',async(code,text)=>{
 enter(render(),'synthetic_one');await proceed();
 hooks.request.mockImplementationOnce(async (_path,options)=>({...base,state:'denied',code,revision:0,operation_id:JSON.parse(options.body).operation_id}));
 await prove('proof_0123456789abcdef');
 const tree=render();
 expect(alert(tree)).toBe(text);
 expect(proofForm(tree)).toBeUndefined();
});

it('a request the service could not read returns to the details',async()=>{
 enter(render(),'synthetic_one');await proceed();
 hooks.request.mockResolvedValueOnce({...base,state:'denied',code:'invalid_request',revision:0,operation_id:null});
 await prove('proof_0123456789abcdef');
 expect(alert(render())).toBe('Check the method and reference, then try again');
});

it('an access denial on a change clears the draft and shows the denied state',async()=>{
 enter(render(),'synthetic_one');await proceed();
 hooks.request.mockImplementationOnce(async (_path,options)=>({...base,state:'denied',code:'access_denied',revision:0,operation_id:JSON.parse(options.body).operation_id}));
 await prove('proof_0123456789abcdef');
 const tree=render();
 expect(status(tree)?.props.title).toBe('Only a private seller can manage their own payout recipient');
 expect(nodes(tree).some(node=>node.type==='form'||node.type==='proof-form')).toBe(false);
 expect(JSON.stringify(hooks.values)).not.toContain('synthetic_one');
});

it.each([['en','Only a private seller can manage their own payout recipient','Your payout recipient could not be loaded'],['ar','يمكن للبائع الفردي فقط إدارة مستلم عائداته','تعذّر تحميل مستلم العائدات']])('a refused account reads as denied and a failed read is plain wording in %s',(locale,denied,failed)=>{
 hooks.locale=locale;
 hooks.read={data:undefined,error:new ApiError(403,'forbidden',''),isError:true,refetch:vi.fn()};
 expect(status(render())?.props.title).toBe(denied);
 expect(nodes(render()).some(node=>node.type==='form')).toBe(false);
 hooks.read={data:undefined,error:new ApiError(503,'unavailable',''),isError:true,refetch:vi.fn()};
 const tree=render();
 expect(status(tree)?.props.title).toBe(failed);
 expect(find(tree,node=>node.type==='fieldset')?.props.disabled).toBe(true);
});

it('shows a saved recipient from the shared read and reloads through it',()=>{
 hooks.read.data={...base,state:'succeeded',revision:2,operation_id:null,method:'bank',reference:'synthetic_two'};
 const tree=render();
 expect(status(tree)?.props.title).toBe('Recipient saved');
 expect(status(tree)?.props.body).toBe('Current recipient: Bank · synthetic_two');
 (button(tree,'Reload current recipient')!.props.onClick as ()=>void)();
 expect(hooks.read.refetch).toHaveBeenCalledTimes(1);
 expect(hooks.request).not.toHaveBeenCalled();
});

it.each(['en','ar'])('offers sign-in and restoration recovery in %s',async locale=>{
 hooks.locale=locale;hooks.owner=undefined;hooks.sessionState='signed-out';
 let tree=render();expect(find(tree,node=>node.type==='a')?.props.href).toBe(`/${locale}/account`);
 hooks.sessionState='unavailable';tree=render();
 expect(status(tree)?.props.title).toBe(locale==='en'?'Session unavailable':'الجلسة غير متاحة');
 await (find(tree,node=>node.type==='button')!.props.onClick as ()=>void)();
 expect(hooks.refresh).toHaveBeenCalledTimes(1);expect(hooks.request).not.toHaveBeenCalled();
 hooks.sessionState='restoring';tree=render();expect(nodes(tree).some(node=>typeof node.props.onClick==='function')).toBe(false);
});

it('says only what the page does: no test-only method names and no unopened verification claims',()=>{
 const source=readFileSync(new URL('../../../../web/features/payout-recipients/page.tsx',import.meta.url),'utf8');
 expect(source).not.toMatch(/Synthetic|بنك تجريبي|موني تجريبي|باي تجريبي|not open yet|verification reference/);
 expect(source).not.toMatch(/localStorage|sessionStorage|document\.cookie/);
});

it.each([['en','Each change needs your password and a fresh code from your authenticator app or an unused recovery code.'],['ar','يتطلب كل تغيير كلمة مرورك ورمزاً جديداً من تطبيق التحقق أو رمز استرداد غير مستخدم.']])('the lead names both codes the verification field accepts in %s',(locale,lead)=>{
 hooks.locale=locale;
 expect(find(render(),node=>node.type==='header')?.props.lead).toBe(lead);
});
