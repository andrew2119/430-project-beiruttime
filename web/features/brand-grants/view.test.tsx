import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import type { ReactNode } from 'react';

const state=vi.hoisted(()=>({locale:'en',items:[] as unknown[],failure:null as null|number,reads:[] as unknown[][]}));
vi.mock('next/navigation',()=>({usePathname:()=>'/en/operations/brand-grants',useRouter:()=>({push:vi.fn(),replace:vi.fn(),prefetch:vi.fn()}),useSearchParams:()=>new URLSearchParams()}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>state.locale}));
vi.mock('@/features/identity/session',()=>({
  useSession:()=>({access_fingerprint:'current-access',principal:{actor:{subject_id:'operator'}}}),
  useSessionState:()=>'authenticated',refreshSession:vi.fn(),authenticatedRequest:vi.fn()
}));
vi.mock('@/lib/page-speed/arrival',()=>({AnswerArrival:({children}:{children:ReactNode})=><div data-page-answer="">{children}</div>}));
vi.mock('@/lib/page-speed/read',async()=>{
  const {ApiError}=await vi.importActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return {usePageRead:(read:{key:unknown[]})=>{
    state.reads.push([...read.key]);
    const error=state.failure?new ApiError(state.failure,'failed',''):null;
    return {isPending:false,isError:!!error,isFetching:false,error,refetch:vi.fn(),data:error?undefined:{items:state.items}};
  }};
});
import GrantsView from './view';

const waiting={quote_id:'quote-0001',quote_revision:1,request_id:'request-0001',request_revision:1,buyer_id:'buyer',
  organization_id:'brand',total_minor:125000,currency:'USD',accepted_at:'2026-11-30T10:00:00Z',grant:null};
const granted={...waiting,quote_id:'quote-0002',request_id:'request-0002',
  grant:{id:'grant-0001',revision:1,status:'valid',reviewer_id:'operator',quote_revision:1,expires_at:'2026-12-07T10:00:00Z',created_at:'2026-11-30T11:00:00Z'}};
const render=()=>renderToStaticMarkup(<GrantsView/>);
beforeEach(()=>{state.locale='en';state.items=[waiting,granted];state.failure=null;state.reads=[];});

it('lists accepted brand quotes with the grant step in both languages',()=>{
  const english=render();
  for(const text of ['Brand approvals','request-0001','quote-0001','1,250.00 USD','Issue grant','No grant yet','Grant issued','Grant valid until'])expect(english).toContain(text);
  expect(state.reads).toContainEqual(['brand-grants.v1','current-access']);
  state.locale='ar';
  const arabic=render();
  for(const text of ['موافقات العلامات التجارية','request-0001','أصدر الإذن','لا يوجد إذن بعد','تم إصدار الإذن'])expect(arabic).toContain(text);
});

it('offers no second grant while one is valid',()=>{
  state.items=[granted];
  expect(render()).not.toContain('Issue grant');
});

it('says when nothing waits for review',()=>{
  state.items=[];
  expect(render()).toContain('No accepted brand quotes');
});

it('separates refused access from an outage and renders no private record for either',()=>{
  for(const [status,title] of [[403,'Access denied'],[503,'Reviews unavailable']] as const) {
    state.failure=status;
    const html=render();
    expect(html).toContain(title);
    expect(html).toContain('role="alert"');
    expect(html).not.toMatch(/request-0001|quote-0001/);
  }
});

it('remounts private records when access changes and stores nothing in the browser',()=>{
  const source=readFileSync(new URL('./view.tsx',import.meta.url),'utf8');
  expect(source).toContain('key={session.access_fingerprint}');
  expect(source).not.toMatch(/localStorage|sessionStorage/);
});
