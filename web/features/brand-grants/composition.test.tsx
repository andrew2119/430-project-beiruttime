import { existsSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';

const state=vi.hoisted(()=>({session:false,status:'restoring'}));
vi.mock('next/navigation',()=>({usePathname:()=>'/en/operations/brand-grants',useRouter:()=>({push:vi.fn(),replace:vi.fn(),prefetch:vi.fn()}),useSearchParams:()=>new URLSearchParams()}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=> 'en'}));
vi.mock('@/shell/access-context',()=>({useAccessContext:()=>({
  fingerprint:state.session?'current-access':null,roles:state.session?['operator']:['public']
})}));
vi.mock('@/features/identity/session',()=>({
  useSession:()=>state.session?{access_fingerprint:'current-access',principal:{actor:{subject_id:'operator'}}}:null,
  useSessionState:()=>state.status,
  refreshSession:vi.fn(), authenticatedRequest:vi.fn()
}));
import { PageReadProvider } from '@/lib/page-speed/provider';
import { authenticatedRequest } from '@/features/identity/session';
import * as reads from './read';
import GrantsView from './view';

const reviewsRead=vi.spyOn(reads,'reviewsRead');
const render=()=>renderToStaticMarkup(<PageReadProvider><GrantsView/></PageReadProvider>);
beforeEach(()=>{state.session=false;state.status='restoring';vi.clearAllMocks();});

it.each(['restoring','unavailable','signed-out'])('withholds private reads while access is %s',status=>{
  state.status=status;
  const html=render();
  expect(html).toContain('Brand approvals');
  if(status==='restoring') {
    expect(html).toContain('Loading accepted quotes');
    expect(html).toContain('aria-busy="true"');
  } else {
    expect(html).toContain(status==='unavailable'?'Reviews unavailable':'Access denied');
    expect(html).toContain('role="alert"');
  }
  expect(reviewsRead).not.toHaveBeenCalled();
  expect(authenticatedRequest).not.toHaveBeenCalled();
});

it('reads the accepted quotes once access is current',()=>{
  state.session=true;state.status='authenticated';
  const html=render();
  expect(html).toContain('Loading accepted quotes');
  expect(reviewsRead).toHaveBeenCalledWith('current-access');
  expect(authenticatedRequest).not.toHaveBeenCalled();
});

it('has its page at the registered operations address',()=>{
  expect(existsSync(new URL('../../app/(brand-grants)/operations/brand-grants/page.tsx',import.meta.url))).toBe(true);
});
