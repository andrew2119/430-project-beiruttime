import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authenticatedRequest } from '@/features/identity/session';
import { mountedHost } from '../listing-editor/mounted-dom';
import { copy } from './copy';
import { DealerImport } from './view';

type Area={label:string;value:string;onValueChange:(value:string)=>void};
const seen=vi.hoisted(()=>({asked:'',locale:'en' as 'en'|'ar',session:null as unknown,area:null as unknown,presses:new Map<unknown,()=>void>()}));
vi.mock('next/navigation',()=>({useRouter:()=>({push:vi.fn()}),useSearchParams:()=>new URLSearchParams(seen.asked)}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>seen.locale}));
vi.mock('@/features/identity/session',()=>({useSession:()=>seen.session,useSessionState:()=>'authenticated',authenticatedRequest:vi.fn(),refreshSession:vi.fn(),signInHref:vi.fn()}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:()=>({data:undefined})}));
vi.mock('../authorized-work/read',()=>({businessNamesRead:vi.fn()}));
vi.mock('@/shell/foundation/page',()=>({
 PageFrame:({children}:{children:ReactNode})=>children,PageBody:({children}:{children:ReactNode})=>children,
 PageHeader:()=>null,PageLoading:()=>null,
}));
vi.mock('@beirut-time/ui/foundation',()=>({
 Textarea:(props:Area)=>{seen.area=props;return null;},
 Button:({children,onClick}:{children:ReactNode;onClick?:()=>void})=>{if(onClick)seen.presses.set(children,onClick);return null;},
 State:({children}:{children?:ReactNode})=>children??null,Card:({children}:{children?:ReactNode})=>children??null,
 ButtonLink:()=>null,Select:()=>null,formatNumber:(value:number)=>String(value),
}));

const first='00000000-0000-4000-8000-000000000001',second='00000000-0000-4000-8000-000000000002';
const member=(access_fingerprint:string)=>({access_fingerprint,principal:{organization_grants:[first,second].map(organization_id=>({organization_id,roles:['dealer']}))}});
const LIST='brand,model,reference,year,condition,location,price_usd,serial\nساعة ⌚ Sample,Field,S-100,2019,Good,Beirut,420.00,SN-0001';
let root:Root;
const area=()=>seen.area as Area;
const show=async(fingerprint:string,organization:string)=>{
 seen.session=member(fingerprint);seen.asked='organization_id='+organization;
 await act(async()=>root.render(createElement(DealerImport)));
};
const type=async(value:string)=>act(async()=>area().onValueChange(value));
const press=async(label:string)=>act(async()=>seen.presses.get(label)!());

describe('a pasted list stays with the sign-in and business that pasted it',()=>{
 beforeEach(()=>{
  const host=mountedHost();
  vi.stubGlobal('document',host.document);vi.stubGlobal('window',host.window);vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  root=createRoot(host.container as unknown as HTMLElement);
  seen.locale='en';seen.area=null;seen.presses.clear();vi.mocked(authenticatedRequest).mockReset();
 });
 afterEach(async()=>{await act(async()=>root.unmount());vi.unstubAllGlobals();});

 it('empties the form for another sign-in or another business',async()=>{
  await show('one',first);await type(LIST);
  await show('one',first);
  expect(area().value).toBe(LIST);
  await show('two',first);
  expect(area().value).toBe('');
  await type(LIST);await show('two',second);
  expect(area().value).toBe('');
 });

 it('keeps the exact list and sends the same bytes again after a language switch',async()=>{
  vi.mocked(authenticatedRequest).mockRejectedValue(new Error('lost answer'));
  await show('one',first);await type(LIST);
  await press(copy.en.send);
  seen.locale='ar';await show('one',first);
  expect(area().label).toBe(copy.ar.table);
  expect(area().value).toBe(LIST);
  await press(copy.ar.retry);
  const calls=vi.mocked(authenticatedRequest).mock.calls;
  expect(calls).toHaveLength(2);
  expect(calls[1]).toEqual(calls[0]);
  expect(calls[0][1]).toMatchObject({method:'POST',body:LIST});
 });

 it('stores nothing in the browser while sending',async()=>{
  const store={getItem:vi.fn(),setItem:vi.fn(),removeItem:vi.fn()},cookie=vi.fn();
  vi.stubGlobal('localStorage',store);vi.stubGlobal('sessionStorage',store);
  Object.defineProperty(document,'cookie',{set:cookie,configurable:true});
  vi.mocked(authenticatedRequest).mockResolvedValue({total:0,offset:0,items:[]});
  await show('one',first);await type(LIST);
  await press(copy.en.send);
  expect(authenticatedRequest).toHaveBeenCalledTimes(1);
  expect(store.setItem).not.toHaveBeenCalled();
  expect(cookie).not.toHaveBeenCalled();
 });
});
