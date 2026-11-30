import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from './en.json';
import ar from './ar.json';
const state=vi.hoisted(()=>({locale:'en',fingerprint:'private-1' as string|null,session:'authenticated'}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>state.locale}));
vi.mock('@/shell/access-context',()=>({useAccessContext:()=>({fingerprint:state.fingerprint})}));
vi.mock('@/features/identity/session',()=>({authenticatedRequest:vi.fn(),useSessionState:()=>state.session,signInHref:(next:string,locale:string)=>`/${locale}/account?next=${encodeURIComponent(next)}`}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:()=>({data:undefined,error:null,isPending:false,isError:false,refetch:vi.fn()})}));
vi.mock('./read',()=>({workRead:vi.fn(),historyRead:vi.fn()}));
vi.mock('@/shell/foundation/page',()=>({
  PageFrame:({children}:{children:ReactNode})=>createElement('section',null,children),
  PageBody:({children}:{children:ReactNode})=>createElement('div',null,children),
  PageHeader:({title,count}:{title:string;count?:ReactNode})=>createElement('header',null,createElement('h1',null,title),count&&createElement('p',null,count)),
}));
import AuthorizedWork from './view';
const render=()=>renderToStaticMarkup(createElement(AuthorizedWork));
describe.each([['en',en],['ar',ar]] as const)('the business job page in %s',(locale,copy)=>{
  beforeEach(()=>{state.locale=locale;state.fingerprint='private-1';state.session='authenticated';});
  it('opens on the job list answer, with the reference lookup folded away',()=>{
    const html=render();
    expect(html).toContain(copy.intro);
    expect(html).toContain(copy.listUnavailable);
    expect(html).toContain(copy.listUnavailableBody);
    expect(html).toContain(copy.find);
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain(copy.notice);
    // The typed reference is drawn only inside the closed disclosure.
    expect(html.indexOf('class="bt-fold"')).toBeGreaterThan(-1);
    expect(html.indexOf('id="work-job"')).toBeGreaterThan(html.indexOf('class="bt-fold"'));
  });
  it('shows only the access answer without a private session',()=>{
    state.fingerprint=null;
    const html=render();
    expect(html).toContain(copy.denied);
    expect(html).not.toContain(copy.listUnavailable);
    expect(html).not.toContain('id="work-job"');
  });
  it('asks a guest once to sign in as staff and brings them back here',()=>{
    state.fingerprint=null;state.session='signed-out';
    const html=render();
    expect(html).toContain(copy.guest.replace(/'/g,'&#x27;'));
    expect(html).toContain(`/${locale}/account?next=${encodeURIComponent('/business/work')}`);
    expect(html).not.toContain(copy.denied);
    expect(html).not.toContain(copy.notice);
    expect(html).not.toContain(copy.intro);
    if(locale==='en') expect(html.split('Sign in as staff to see your business&#x27;s jobs')).toHaveLength(2);
  });
  it('shows loading, not a refusal, while the sign-in is restored',()=>{
    state.fingerprint=null;state.session='restoring';
    const html=render();
    expect(html).toContain('role="status"');
    expect(html).toContain(copy.restoring);
    expect(html).not.toContain(copy.denied);
    expect(html).not.toContain(copy.guest.replace(/'/g,'&#x27;'));
  });
});
