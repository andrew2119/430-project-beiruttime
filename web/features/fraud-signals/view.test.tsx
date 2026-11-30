import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import type { ReactNode } from 'react';

const state=vi.hoisted(()=>({locale:'en',cases:[] as unknown[],next:null as number|null,checks:[] as unknown[],failure:null as null|number,reads:[] as unknown[][]}));
vi.mock('next/navigation',()=>({usePathname:()=>'/en/operations/fraud-signals',useRouter:()=>({push:vi.fn(),replace:vi.fn(),prefetch:vi.fn()}),useSearchParams:()=>new URLSearchParams()}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>state.locale}));
vi.mock('@/features/identity/session',()=>({
  useSession:()=>({access_fingerprint:'current-access',principal:{actor:{subject_id:'reviewer'}}}),
  useSessionState:()=>'authenticated',refreshSession:vi.fn(),authenticatedRequest:vi.fn()
}));
vi.mock('@/lib/page-speed/arrival',()=>({AnswerArrival:({children}:{children:ReactNode})=><div data-page-answer="">{children}</div>}));
vi.mock('@/lib/page-speed/read',async()=>{
  const {ApiError}=await vi.importActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return {usePageRead:(read:{key:unknown[]})=>{
    state.reads.push([...read.key]);
    const error=state.failure?new ApiError(state.failure,'failed',''):null;
    const data=read.key[0]==='fraud-signals.cases.v1'?{items:state.cases,next_offset:state.next}
      :{items:state.checks,total:state.checks.length,page:1,page_size:20,binding:{organization_id:'o',subject_id:'s',watch_id:'w',source_revision:1,record_revision:0}};
    return {isPending:false,isError:!!error,isFetching:false,error,refetch:vi.fn(),data:error?undefined:data};
  }};
});
import SignalsView from './view';

const held={id:'held-case',target_kind:'listing',target_id:'listing',category:'counterfeit',status:'assigned',revision:2,assigned_to:'reviewer',created_at:'2026-11-18T00:00:00Z'};
const check={operation_id:'operation-0001',state:'review_required',reasons:[{kind:'exact_photo_reuse',count:2}],next_review_at:'2026-11-19T00:00:00Z'};
const render=()=>renderToStaticMarkup(<SignalsView/>);
beforeEach(()=>{state.locale='en';state.cases=[held];state.next=null;state.checks=[check];state.failure=null;state.reads=[];});

it('shows the held listing report, its warnings and the way to run a check in both languages',()=>{
  const english=render();
  for(const text of ['held-case','Counterfeit','Run check','Manual review required','Same photograph used on another watch','operation-0001','never prove fraud'])expect(english).toContain(text);
  expect(state.reads).toContainEqual(['fraud-signals.v1','current-access','held-case',1]);
  state.locale='ar';
  const arabic=render();
  for(const text of ['held-case','تقليد','شغّل الفحص','مراجعة يدوية مطلوبة','operation-0001'])expect(arabic).toContain(text);
});

it('offers only listing reports this reviewer holds, and reads no checks without one',()=>{
  state.cases=[{...held,id:'someone-else',assigned_to:'other'},{...held,id:'message-case',target_kind:'message'},{...held,id:'closed-case',status:'decided'}];
  for(const [locale,title] of [['en','No listing reports are assigned to you'],['ar','لا توجد بلاغات إعلانات مسندة إليك']]) {
    state.locale=locale;state.reads=[];
    const html=render();
    expect(html).toContain(title);
    expect(html).toContain(`href="/${locale}/operations/moderation"`);
    expect(html).not.toMatch(/someone-else|message-case|closed-case/);
    expect(state.reads.map(key=>key[0])).toEqual(['fraud-signals.cases.v1']);
  }
});

it('keeps later pages of reports reachable when this page holds none',()=>{
  state.cases=[];state.next=25;
  expect(render()).toContain('Next page');
});

it('says what a check without a match does and does not show',()=>{
  state.checks=[{...check,state:'no_observable_signal',reasons:[]}];
  const html=render();
  expect(html).toContain('No observable signal');
  expect(html).toContain('does not show the listing is genuine');
});

it('separates refused access from an outage and renders no private record for either',()=>{
  for(const [status,title] of [[403,'Access denied'],[503,'Signals unavailable']] as const) {
    state.failure=status;
    const html=render();
    expect(html).toContain(title);
    expect(html).toContain('role="alert"');
    expect(html).not.toMatch(/held-case|operation-0001/);
  }
});

it('remounts private records when access changes and stores nothing in the browser',()=>{
  const source=readFileSync(new URL('./view.tsx',import.meta.url),'utf8');
  expect(source).toContain('key={session.access_fingerprint}');
  expect(source).not.toMatch(/key=\{locale\}|localStorage|sessionStorage/);
});
