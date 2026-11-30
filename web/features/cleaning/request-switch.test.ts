import type { ReactElement, ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
const hooks=vi.hoisted(()=>({stores:new Map<string,unknown[]>(),values:[] as unknown[],cursor:0,request:'',data:{} as unknown}));
const calls=vi.hoisted(()=>({send:vi.fn(),lookup:vi.fn()}));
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
  useEffect:()=>{},
}));
vi.mock('next/navigation',()=>({useSearchParams:()=>new URLSearchParams(`request=${hooks.request}`)}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=> 'en'}));
vi.mock('@/shell/access-context',()=>({useAccessContext:()=>({fingerprint:'current'})}));
vi.mock('@/features/identity/session',()=>({useSession:()=>null,useSessionState:()=> 'authenticated',authenticatedRequest:vi.fn()}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:()=>({data:hooks.data,isPending:false,isError:false,refetch:vi.fn()})}));
vi.mock('./api',()=>({cleaningRead:()=>({}),sendCleaning:calls.send,lookupCleaning:calls.lookup}));
import fixtures from '../../../packages/contracts-service/cleaning/fixtures.json';
import Cleaning from './view';
import { copy } from './copy';
type Node=ReactElement<Record<string, unknown>>;
const first='00000000-0000-4000-8000-000000000002', second='00000000-0000-4000-8000-000000000099';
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
  const page=mount('scope',Cleaning() as Node);
  const own=(page.props.children as Node[])[1].props.children as Node;
  const request=mount('own',own);
  return {request,form:mount(String(request.key),request)};
}
beforeEach(()=>{hooks.stores.clear();hooks.request=first;hooks.data={record:null,quote:null,binding:fixtures.request};calls.send.mockReset();calls.lookup.mockReset();});
it('keeps an uncertain request open through an address change and retries the same command',async()=>{
  calls.send.mockRejectedValueOnce(new Error('no answer'));
  let screen=render();
  const submit=find(screen.form,element=>element.type==='form')!.props.onSubmit as (event:{preventDefault:()=>void})=>void;
  submit({preventDefault:vi.fn()});
  hooks.request=second;
  await vi.waitFor(()=>expect(find(render().form,element=>element.props.children===copy.en.retry)).toBeDefined());
  screen=render();
  expect(screen.request.key).toBe(first);
  expect(screen.request.props.subject).toBe(first);
  const command=calls.send.mock.calls[0][0];
  calls.lookup.mockResolvedValue({result:null,state:'unknown'});
  calls.send.mockResolvedValue({...fixtures.request,state:'requested',revision:1});
  (find(screen.form,element=>element.props.children===copy.en.retry)!.props.onClick as ()=>void)();
  await vi.waitFor(()=>expect(render().request.key).toBe(second));
  expect(calls.lookup.mock.calls[0][0]).toEqual(command);
  expect(calls.send.mock.calls[1][0]).toEqual(command);
});
