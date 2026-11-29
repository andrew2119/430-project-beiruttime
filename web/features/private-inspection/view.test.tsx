import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(()=>({locale:'en' as 'en'|'ar',roles:[] as string[]}));
const pageRead = vi.hoisted(()=>vi.fn(()=>({data:undefined,error:null,isPending:false,isFetching:false,refetch:vi.fn()})));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>state.locale}));
vi.mock('@/features/identity/session',()=>({useSession:()=>({access_fingerprint:'scope',principal:{roles:state.roles}}),useSessionState:()=>'authenticated',refreshSession:vi.fn(),authenticatedRequest:vi.fn()}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:pageRead}));
import InspectionView from './view';
import { copy } from './copy';

describe('inspections before their live service',()=>{
  beforeEach(()=>{ state.roles=[]; pageRead.mockClear(); });
  it.each(['en','ar'] as const)('says so plainly, reads nothing and offers no retry in %s',locale=>{
    state.locale=locale;state.roles=['buyer'];
    const html=renderToStaticMarkup(<InspectionView/>);
    expect(html).toContain(copy[locale].notYet);
    expect(html).toContain(copy[locale].notYetBody);
    expect(html).toContain(`href="/${locale}/watches"`);
    expect(html).not.toContain(copy[locale].retry);
    expect(html).not.toContain(copy[locale].subject);
    expect(html).not.toContain(`/${locale}/operations/`);
    expect(pageRead).not.toHaveBeenCalled();
  });
  it.each(['en','ar'] as const)('shows an operator the operations tabs and the seller checks next in %s',locale=>{
    state.locale=locale;state.roles=['operator'];
    const html=renderToStaticMarkup(<InspectionView/>);
    expect(html).toContain(copy[locale].openVerification);
    expect(html).toContain(`href="/${locale}/operations/verification"`);
    expect(html).toMatch(new RegExp(`<a[^>]*aria-current="page"[^>]*href="/${locale}/operations/inspections"`));
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
  });
});
