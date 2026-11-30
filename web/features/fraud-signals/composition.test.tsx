import { existsSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';

const state=vi.hoisted(()=>({session:false,status:'restoring'}));
vi.mock('next/navigation',()=>({usePathname:()=>'/en/operations/fraud-signals',useRouter:()=>({push:vi.fn(),replace:vi.fn(),prefetch:vi.fn()}),useSearchParams:()=>new URLSearchParams()}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=> 'en'}));
vi.mock('@/shell/access-context',()=>({useAccessContext:()=>({
  fingerprint:state.session?'current-access':null,roles:state.session?['operator']:['public']
})}));
vi.mock('@/features/identity/session',()=>({
  useSession:()=>state.session?{access_fingerprint:'current-access',principal:{actor:{subject_id:'reviewer'}}}:null,
  useSessionState:()=>state.status,
  refreshSession:vi.fn(), authenticatedRequest:vi.fn()
}));
import { PageReadProvider } from '@/lib/page-speed/provider';
import { authenticatedRequest } from '@/features/identity/session';
import * as reads from './read';
import SignalsView from './view';

const casesRead=vi.spyOn(reads,'casesRead');
const signalRead=vi.spyOn(reads,'signalRead');
const render=()=>renderToStaticMarkup(<PageReadProvider><SignalsView/></PageReadProvider>);
beforeEach(()=>{state.session=false;state.status='restoring';vi.clearAllMocks();});

it.each(['restoring','unavailable','signed-out'])('withholds private reads while access is %s',status=>{
  state.status=status;
  const html=render();
  expect(html).toContain('Fraud signals');
  if(status==='restoring') {
    expect(html).toContain('Loading private signals');
    expect(html).toContain('aria-busy="true"');
  } else {
    expect(html).toContain(status==='unavailable'?'Signals unavailable':'Access denied');
    expect(html).toContain('role="alert"');
  }
  expect(casesRead).not.toHaveBeenCalled();
  expect(signalRead).not.toHaveBeenCalled();
  expect(authenticatedRequest).not.toHaveBeenCalled();
});

it('asks only for the reviewer\u2019s reports until one is held',()=>{
  state.session=true;state.status='authenticated';
  const html=render();
  expect(html).toContain('Loading private signals');
  expect(html).toContain('aria-busy="true"');
  expect(html).not.toContain('Signals unavailable');
  expect(casesRead).toHaveBeenCalledWith('current-access',0);
  expect(signalRead).not.toHaveBeenCalled();
  expect(authenticatedRequest).not.toHaveBeenCalled();
});

it('has its page at the registered operations address',()=>{
  expect(existsSync(new URL('../../app/(fraud-signals)/operations/fraud-signals/page.tsx',import.meta.url))).toBe(true);
});
