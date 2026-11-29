import type { ReactElement, ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import ReductionView from '@/features/reduction/view';
import { copy } from '@/features/reduction/copy';

/**
 * The bracelet record now comes from the address. An action whose result is
 * uncertain must keep its own record open, and the note that a measurement is not
 * final fit approval must reach whoever opens a record, not only the customer's form.
 */
const hooks=vi.hoisted(()=>({stores:new Map<string,unknown[]>(),values:[] as unknown[],cursor:0,query:'',data:{} as unknown}));
const calls=vi.hoisted(()=>({send:vi.fn()}));
vi.mock('react',async original=>({
  ...await original<typeof import('react')>(),
  useState:(initial:unknown)=>{
    const values=hooks.values,index=hooks.cursor++;
    if(!(index in values)) values[index]=initial;
    return [values[index],(value:unknown)=>{values[index]=value;}];
  },
  useRef:(initial:unknown)=>{
    const values=hooks.values,index=hooks.cursor++;
    if(!(index in values)) values[index]={current:initial};
    return values[index];
  },
}));
vi.mock('next/navigation',()=>({useSearchParams:()=>new URLSearchParams(hooks.query)}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=> 'en'}));
vi.mock('@/features/identity/session',()=>({useSession:()=>({access_fingerprint:'current'}),useSessionState:()=> 'authenticated',authenticatedRequest:vi.fn()}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:()=>({data:hooks.data,isPending:false,error:null,refetch:vi.fn()})}));
vi.mock('@/features/reduction/api',async original=>({...await original<typeof import('@/features/reduction/api')>(),recordRead:()=>({}),send:calls.send}));

type Node=ReactElement<Record<string, unknown>>;
const first='00000000-0000-4000-8000-000000000001', second='00000000-0000-4000-8000-000000000002', business='00000000-0000-4000-8000-000000000003';
const context={permission:'buyer_request',choices:[{id:'choice',kind:'removable_links',compatible:true}],authorized_recipient_ids:['recipient'],removable_link_ids:[],accepted_exceptions:[],accepted_straps:[]};
/** Calls one component with its own remembered state, as one mounted instance. */
function mount(name:string,element:Node) {
  if(!hooks.stores.has(name)) hooks.stores.set(name,[]);
  hooks.values=hooks.stores.get(name)!;hooks.cursor=0;
  return (element.type as (props:Record<string,unknown>)=>ReactNode)(element.props) as Node;
}
function find(node:unknown,match:(element:Node)=>boolean):Node|undefined {
  if(Array.isArray(node)) return node.map(child=>find(child,match)).find(Boolean);
  if(!node||typeof node!=='object'||!('props' in node)) return undefined;
  const element=node as Node;
  return match(element)?element:find(element.props.children,match);
}
function render() {
  const page=mount('page',{type:ReductionView,props:{}} as unknown as Node);
  const body=(page.props.children as Node[])[1];
  const record=mount('private',body.props.children as Node).props.children as Node;
  return {record,form:mount(String(record.key),record)};
}
const labelled=(tree:Node,label:string)=>find(tree,element=>element.props.label===label)!.props.onValueChange as (value:string)=>void;
beforeEach(()=>{hooks.stores.clear();hooks.query=`record=${first}&organization_id=${business}`;hooks.data={record:null,context};calls.send.mockReset();});

it('keeps an uncertain record open through an address change and retries the same command',async()=>{
  calls.send.mockRejectedValueOnce(new Error('no answer'));
  let screen=render();
  const original=screen.record.key;
  const t=copy.en;
  labelled(screen.form,t.choice)('choice');labelled(screen.form,t.target)('17.5');labelled(screen.form,t.source)('tape');labelled(screen.form,t.method)('wrapped');labelled(screen.form,t.recipient)('recipient');
  screen=render();
  (find(screen.form,element=>element.type==='form')!.props.onSubmit as (event:{preventDefault:()=>void})=>void)({preventDefault:vi.fn()});
  hooks.query=`record=${second}&organization_id=${business}`;
  await vi.waitFor(()=>expect(find(render().form,element=>element.props.body===t.pendingBody)).toBeDefined());
  screen=render();
  expect(screen.record.key).toBe(original);
  const command=calls.send.mock.calls[0][2];
  calls.send.mockResolvedValue({state:'requested'});
  (find(screen.form,element=>element.props.children===t.retry)!.props.onClick as ()=>void)();
  await vi.waitFor(()=>expect(render().record.key).toBe(`${second}:${business}`));
  expect(calls.send.mock.calls[1][0]).toBe(first);
  expect(calls.send.mock.calls[1][2]).toEqual(command);
});

it('tells assigned work that a saved measurement is not final fit approval',()=>{
  hooks.data={record:{state:'requested',target:{value:'17.5',unit:'cm',source:'tape',method:'wrapped'},recipient_id:'recipient',removed_count:0,returned_count:0},context:{...context,permission:'assigned_work'}};
  expect(find(render().form,element=>element.props.children===copy.en.measurement)).toBeDefined();
});
