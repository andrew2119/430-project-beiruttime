import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
const current=vi.hoisted(()=>({locale:'en' as 'en'|'ar',session:null as unknown,result:{} as unknown}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>current.locale}));
vi.mock('@/features/identity/session',()=>({useSession:()=>current.session,useSessionState:()=>'signed-out',refreshSession:vi.fn(),authenticatedRequest:vi.fn()}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:()=>current.result}));
vi.mock('@/lib/page-speed/arrival',()=>({AnswerArrival:({children}:{children:React.ReactNode})=>children}));
import AuditScreen, { SourcePanel } from './screen';
const fixture=JSON.parse(readFileSync(new URL('../../../packages/contracts-comms/audit-references/fixtures.json',import.meta.url),'utf8'));
// A declined record is the outcome of one change. An account without audit access is a different fact.
const WORDS={en:{record:'Private access denied',account:'This account has no audit access'},ar:{record:'رُفض الوصول الخاص',account:'لا توجد صلاحية تدقيق لهذا الحساب'}} as const;

describe.each(['en','ar'] as const)('%s audit access wording',locale=>{
  it('does not put the account message on a declined record',()=>{
    current.locale=locale;
    const page={...fixture.success,items:[{...fixture.success.items[0],state:'denied'}]};
    current.result={isPending:false,isError:false,isFetching:false,data:{results:[{source:'orders',state:'ready',page}]},refetch:vi.fn()};
    const html=renderToStaticMarkup(<SourcePanel source="orders" initial={fixture.query} scope="current"/>);
    expect(html).toContain(`<dd>${WORDS[locale].record}</dd>`);
    expect(html).not.toContain(WORDS[locale].account);
  });
  it('tells an operator without audit access so and offers no search',()=>{
    current.locale=locale;
    current.session={access_fingerprint:'current',principal:{actor:{organization_id:null},roles:['operator'],permissions:[],organizations:[],organization_grants:[]}};
    const html=renderToStaticMarkup(<AuditScreen/>);
    expect(html).toContain(WORDS[locale].account);
    expect(html).toContain(`href="/${locale}/operations/dashboard"`);
    expect(html).not.toContain('<form');
  });
});
