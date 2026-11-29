import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from './en.json';
import ar from './ar.json';
const state=vi.hoisted(()=>({locale:'en',fingerprint:'private-1' as string|null}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>state.locale}));
vi.mock('@/shell/access-context',()=>({useAccessContext:()=>({fingerprint:state.fingerprint})}));
vi.mock('@/features/identity/session',()=>({authenticatedRequest:vi.fn()}));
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
  beforeEach(()=>{state.locale=locale;state.fingerprint='private-1';});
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
});
