import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from './en.json';
import ar from './ar.json';
const state=vi.hoisted(()=>({locale:'en',fingerprint:'private-1' as string|null,session:'authenticated'}));
vi.mock('next/navigation',()=>({useSearchParams:()=>new URLSearchParams('')}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>state.locale}));
vi.mock('@/shell/access-context',()=>({useAccessContext:()=>({fingerprint:state.fingerprint})}));
vi.mock('@/features/identity/session',()=>({authenticatedRequest:vi.fn(),useSessionState:()=>state.session,
  useSession:()=>state.session==='authenticated'?{principal:{organization_grants:[{organization_id:'business-1',permissions:['business.jobs.write'],roles:[]}]}}:null,
  signInHref:(next:string,locale:string)=>`/${locale}/account?next=${encodeURIComponent(next)}`}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:()=>({data:undefined,error:null,isPending:true,isError:false,isFetching:true,refetch:vi.fn()})}));
vi.mock('@/shell/foundation/page',()=>({
  PageFrame:({children}:{children:ReactNode})=>createElement('section',null,children),
  PageBody:({children}:{children:ReactNode})=>createElement('div',null,children),
  PageHeader:({title,notice}:{title:string;notice?:ReactNode})=>createElement('header',null,createElement('h1',null,title),notice),
}));
import AuthorizedWork from './view';
const render=()=>renderToStaticMarkup(createElement(AuthorizedWork));
/** Text as it appears in markup, where an apostrophe is written as a reference. */
const shown=(text:string)=>text.replace(/'/g,'&#x27;');
describe.each([['en',en],['ar',ar]] as const)('the care jobs page in %s',(locale,copy)=>{
  beforeEach(()=>{state.locale=locale;state.fingerprint='private-1';state.session='authenticated';});
  it('opens on the job list for a signed-in member of staff',()=>{
    const html=render();
    expect(html).toContain(shown(copy.jobs));
    expect(html).toContain(shown(copy.jobsLoading));
    expect(html).not.toContain(shown(copy.noBusiness));
    expect(html).not.toContain(shown(copy.guestBody));
  });
  it('shows only the access answer without a private session',()=>{
    state.fingerprint=null;
    const html=render();
    expect(html).toContain(shown(copy.noBusiness));
    expect(html).not.toContain(shown(copy.jobsLoading));
    expect(html).not.toContain('id="work-job"');
  });
  it('asks a guest once to sign in as staff and brings them back here',()=>{
    state.fingerprint=null;state.session='signed-out';
    const html=render();
    expect(html.split(shown(copy.guestBody))).toHaveLength(2);
    expect(html).toContain(`/${locale}/account?next=${encodeURIComponent('/business/work')}`);
    expect(html).not.toContain(shown(copy.noBusiness));
    expect(html).not.toContain(shown(copy.notice));
    expect(html).not.toContain(shown(copy.jobsLoading));
  });
  it('shows loading, not a refusal, while the sign-in is restored',()=>{
    state.fingerprint=null;state.session='restoring';
    const html=render();
    expect(html).toContain('role="status"');
    expect(html).toContain(shown(copy.checking));
    expect(html).not.toContain(shown(copy.noBusiness));
    expect(html).not.toContain(shown(copy.guestBody));
  });
});
