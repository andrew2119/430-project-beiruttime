import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from './en.json';
import ar from './ar.json';
const state=vi.hoisted(()=>({locale:'en',fingerprint:null as string|null,session:'signed-out',grants:[] as {organization_id:string;permissions:string[]}[]}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>state.locale}));
vi.mock('@/shell/access-context',()=>({useAccessContext:()=>({fingerprint:state.fingerprint})}));
vi.mock('next/navigation',()=>({useSearchParams:()=>new URLSearchParams()}));
vi.mock('@/features/identity/session',()=>({authenticatedRequest:vi.fn(),useSessionState:()=>state.session,
  useSession:()=>state.session==='authenticated'?{principal:{organization_grants:state.grants}}:null,
  signInHref:(next:string,locale:string)=>`/${locale}/account?next=${encodeURIComponent(next)}`}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:()=>({data:undefined,error:null,isPending:true,isError:false,isFetching:false,refetch:vi.fn()})}));
vi.mock('./read',()=>({jobsRead:vi.fn(),workRead:vi.fn(),historyRead:vi.fn(),qualityRead:vi.fn(),sendCheck:vi.fn(),businessNamesRead:vi.fn(),agreedLinesRead:vi.fn(),subjectRead:vi.fn(),sendCommand:vi.fn(),operationRead:vi.fn()}));
vi.mock('./arrival',()=>({default:()=>null}));
vi.mock('./requests',()=>({default:()=>createElement('p',null,'requests-section')}));
vi.mock('@/shell/foundation/page',()=>({
  PageFrame:({children}:{children:ReactNode})=>createElement('section',null,children),
  PageBody:({children}:{children:ReactNode})=>createElement('div',null,children),
  PageHeader:({title,notice}:{title:string;notice?:ReactNode})=>createElement('header',null,createElement('h1',null,title),notice),
}));
import AuthorizedWork from './view';
import QualityDesk from './quality-desk';
const render=()=>renderToStaticMarkup(createElement(AuthorizedWork));
const text=(value:string)=>value.replace(/'/g,'&#x27;');
describe.each([['en',en],['ar',ar]] as const)('the business job page in %s',(locale,copy)=>{
  beforeEach(()=>{state.locale=locale;state.fingerprint=null;state.session='signed-out';state.grants=[];});
  it('asks a guest once to sign in as staff and brings them back here',()=>{
    const html=render();
    expect(html.split(text(copy.guestBody))).toHaveLength(2);
    expect(html).toContain(`/${locale}/account?next=${encodeURIComponent('/business/work')}`);
    expect(html).not.toContain(text(copy.noBusiness));
    expect(html).not.toContain(text(copy.notice));
  });
  it('shows loading, not a refusal, while the sign-in is restored',()=>{
    state.session='restoring';
    const html=render();
    expect(html).toContain('role="status"');
    expect(html).toContain(text(copy.checking));
    expect(html).not.toContain(text(copy.noBusiness));
    expect(html).not.toContain(text(copy.guestBody));
  });
  it('says the sign-in could not be checked, not that access was refused',()=>{
    state.session='unavailable';
    const html=render();
    expect(html).toContain(text(copy.sessionUnavailable));
    expect(html).not.toContain(text(copy.noBusiness));
  });
  it('tells a signed-in person without the jobs permission what to ask for',()=>{
    state.session='authenticated';state.fingerprint='private-1';
    const html=render();
    expect(html).toContain(text(copy.noBusiness));
    expect(html).not.toContain('requests-section');
  });
  it('opens on the job list for a member who may work jobs',()=>{
    state.session='authenticated';state.fingerprint='private-1';
    state.grants=[{organization_id:'shop-1',permissions:['business.jobs.write']}];
    const html=render();
    expect(html).toContain('requests-section');
    expect(html).toContain(text(copy.jobsLoading));
    expect(html).not.toContain(text(copy.noBusiness));
  });
});
describe.each([['en',en],['ar',ar]] as const)('the quality and fit page in %s',(locale,copy)=>{
  const desk=()=>renderToStaticMarkup(createElement(QualityDesk));
  beforeEach(()=>{state.locale=locale;state.fingerprint=null;state.session='signed-out';state.grants=[];});
  it('asks a guest to sign in as staff and brings them back here',()=>{
    const html=desk();
    expect(html.split(text(copy.qualityGuest))).toHaveLength(2);
    expect(html).toContain(`/${locale}/account?next=${encodeURIComponent('/business/quality')}`);
    expect(html).not.toContain(text(copy.qualityAbout));
  });
  it('tells a signed-in person without the jobs permission what to ask for',()=>{
    state.session='authenticated';state.fingerprint='private-1';
    const html=desk();
    expect(html).toContain(text(copy.noBusiness));
    expect(html).not.toContain(text(copy.qualityAbout));
  });
  it('says what the check covers above the job list, naming no internal reference',()=>{
    state.session='authenticated';state.fingerprint='private-1';
    state.grants=[{organization_id:'shop-1',permissions:['business.jobs.write']},{organization_id:'shop-2',permissions:['business.records.read']}];
    const html=desk();
    expect(html.split(text(copy.qualityAbout))).toHaveLength(2);
    expect(html).toContain(text(copy.jobsLoading));
    // The business choice carries names or places; its values never reach the words on the page.
    expect(html.replace(/<[^>]*>/g,' ')).not.toContain('shop-1');
  });
});
