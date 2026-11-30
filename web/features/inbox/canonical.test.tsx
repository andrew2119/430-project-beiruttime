import {beforeEach, expect, it, vi} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {ApiError} from '@/lib/api/client';
import {CanonicalInboxPage} from './canonical';

const setup=vi.hoisted(()=>({scope:'one-scope',notices:{},preference:{},read:vi.fn()}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=> 'en'}));
vi.mock('next/navigation',()=>({useRouter:()=>({push:vi.fn()})}));
vi.mock('next/link',()=>({default:'a'}));
vi.mock('@/features/identity/session',()=>({useSession:()=>({access_fingerprint:setup.scope}),useSessionState:()=> 'authenticated',
  authenticatedRequest:vi.fn(),refreshSession:vi.fn(),signInHref:()=>'/en/account'}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:(read:{key:readonly unknown[]})=>{
  setup.read(read.key);
  return read.key[2]==='preferences'?setup.preference:setup.notices;
}}));
const draw=()=>renderToStaticMarkup(<CanonicalInboxPage/>);
beforeEach(()=>{
  setup.scope='one-scope';setup.read.mockClear();
  setup.notices={data:{items:[],total_count:8,unread_count:3,next_cursor:null}};
  setup.preference={isPending:true,isFetching:true};
});

it('shows answered notices and a pending preference without drawing a false unchecked switch',()=>{
  const html=draw();
  expect(html).toContain('data-page-answer=""');expect(html).toContain('>8</span>');
  expect(html).toContain('aria-busy="true"');expect(html).not.toContain('role="switch"');
});

it('keeps an enabled preference visible but not actionable after a temporary refresh failure',()=>{
  setup.preference={data:{optional_enabled:true,revision:2},isError:true,error:new ApiError(503,'unavailable','')};
  const html=draw();
  const input=html.match(/<input\b[^>]*role="switch"[^>]*>/)?.[0];
  expect(input).toContain('checked=""');expect(input).toContain('disabled=""');
  expect(html.match(/role="alert"/g)).toHaveLength(1);
});

it('does not show held data on denial or ask a new access scope with the old key',()=>{
  setup.preference={data:{optional_enabled:true,revision:2},isError:true,error:new ApiError(403,'denied','')};
  const html=draw();expect(html).not.toContain('role="switch"');expect(html).not.toContain('data-page-answer');
  setup.scope='next-scope';setup.notices={isPending:true,isFetching:true};setup.preference={isPending:true,isFetching:true};
  setup.read.mockClear();const next=draw();
  expect(next).not.toContain('role="switch"');expect(next).not.toContain('data-page-answer');
  expect(setup.read.mock.calls.map(([key])=>key)).toEqual([['inbox','next-scope','notices',null],['inbox','next-scope','preferences']]);
});
