import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Cleaning from '@/features/cleaning/view';
import FitMeasurement from '@/features/fit-measurement/view';
import ReductionView from '@/features/reduction/view';
import { copy } from '@/features/care-start/copy';

/**
 * A care page told a signed-out customer to sign in and gave no button, and the
 * sign-in return list left every care address out, so the one care button that
 * existed ended on the account page. The real return rule runs here.
 */
const state=vi.hoisted(()=>({locale:'en' as 'en'|'ar',query:''}));
vi.mock('next/navigation',()=>({useSearchParams:()=>new URLSearchParams(state.query)}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>state.locale}));
vi.mock('@/shell/access-context',()=>({useAccessContext:()=>({fingerprint:null,roles:[]})}));
vi.mock('@/features/identity/session',async original=>({...await original<typeof import('@/features/identity/session')>(),useSession:()=>null,useSessionState:()=>'signed-out'}));

const one='00000000-0000-4000-8000-000000000001',two='00000000-0000-4000-8000-000000000002',three='00000000-0000-4000-8000-000000000003';
const PAGES=[
  {page:'cleaning',View:Cleaning,query:`request=${one}`,partial:'request=not-a-request'},
  {page:'fit',View:FitMeasurement,query:`subject_id=${one}&watch_id=${two}&organization_id=${three}`,partial:`watch_id=${two}`},
  {page:'reduction',View:ReductionView,query:`record=${one}&organization_id=${two}`,partial:`record=${one}`},
] as const;
beforeEach(()=>{state.locale='en';state.query='';});

describe.each(PAGES)('the signed-out $page page',({page,View,query,partial})=>{
  it.each(['en','ar'] as const)('offers sign-in that returns to the same address in %s',locale=>{
    for(const search of ['',query,partial]) {
      state.locale=locale;state.query=search;
      const html=renderToStaticMarkup(<View/>);
      const back=`/care/${page}${search?`?${search}`:''}`;
      expect(html).toContain(`href="/${locale}/account?next=${encodeURIComponent(back)}"`);
      expect(html).toContain(copy[locale][page].signInTitle);
      expect(html).toContain(`href="/${locale}/services?purpose=servicing"`);
      expect(html,'no reference is typed').not.toContain('<input');
    }
  });
});
