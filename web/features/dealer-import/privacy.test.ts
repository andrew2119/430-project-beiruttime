import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authenticatedRequest } from '@/features/identity/session';
import { copy } from './copy';
import { DealerImport, ImportForm } from './view';

const seen=vi.hoisted(()=>({values:[] as unknown[],state:0,asked:'',session:null as unknown}));
vi.mock('react',async importOriginal=>({
 ...await importOriginal<typeof import('react')>(),
 useState:(initial:unknown)=>{const index=seen.state++;if(!(index in seen.values))seen.values[index]=initial;return [seen.values[index],(value:unknown)=>{seen.values[index]=value;}];},
 useRef:(initial:unknown)=>({current:initial}),
}));
vi.mock('next/navigation',()=>({useRouter:()=>({push:vi.fn()}),useSearchParams:()=>new URLSearchParams(seen.asked)}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>'en'}));
vi.mock('@/features/identity/session',()=>({useSession:()=>seen.session,useSessionState:()=>'authenticated',authenticatedRequest:vi.fn(),refreshSession:vi.fn(),signInHref:vi.fn()}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:()=>({data:undefined})}));
vi.mock('./read',()=>({namesRead:vi.fn()}));

const first='00000000-0000-4000-8000-000000000001',second='00000000-0000-4000-8000-000000000002';
const member=(access_fingerprint:string)=>({access_fingerprint,principal:{organization_grants:[first,second].map(organization_id=>({organization_id,roles:['dealer']}))}});
type Node=ReactElement<{children?:ReactNode;onClick?:()=>void}>;
function find(node:ReactNode,match:(element:Node)=>boolean):Node|undefined{
 if(Array.isArray(node))return node.map(child=>find(child,match)).find(Boolean);
 if(!isValidElement(node))return undefined;
 const element=node as Node;
 return match(element)?element:find(element.props.children,match);
}
const form=(fingerprint:string,organization:string)=>{
 seen.session=member(fingerprint);seen.asked='organization_id='+organization;
 return find(DealerImport(),element=>element.type===ImportForm)!;
};

describe('a pasted list stays with the sign-in and business that pasted it',()=>{
 beforeEach(()=>{seen.values=[];seen.state=0;vi.clearAllMocks();vi.unstubAllGlobals();});

 it('starts an empty form for a new sign-in or another business',()=>{
  const key=form('one',first).key;
  expect(form('one',first).key).toBe(key);
  expect(form('two',first).key).not.toBe(key);
  expect(form('one',second).key).not.toBe(key);
 });

 it('stores nothing in the browser while sending',async()=>{
  const store={getItem:vi.fn(),setItem:vi.fn(),removeItem:vi.fn()},cookie=vi.fn();
  vi.stubGlobal('localStorage',store);vi.stubGlobal('sessionStorage',store);
  vi.stubGlobal('document',{set cookie(value:string){cookie(value);}});
  vi.mocked(authenticatedRequest).mockResolvedValueOnce({total:0,offset:0,items:[]});
  seen.values=['Sample,Field Automatic,S-100,2019,Good,Beirut,420.00,SN-0001'];
  const tree=ImportForm({fingerprint:'one',organization:first});
  find(tree,element=>element.props.children===copy.en.send)!.props.onClick!();
  await vi.waitFor(()=>expect(seen.values[3]).toBe(false));
  expect(authenticatedRequest).toHaveBeenCalledTimes(1);
  expect(store.setItem).not.toHaveBeenCalled();
  expect(cookie).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
 });
});
