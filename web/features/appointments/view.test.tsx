import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { LocaleContext } from '@/shell/locale-context';
import Appointments from './view';
import BusinessAppointments from './business';
import en from './en.json';
import ar from './ar.json';

const world = vi.hoisted(()=>({session:null as unknown,answers:{} as Record<string,unknown>,errors:{} as Record<string,Error>}));
vi.mock('next/navigation',()=>({useRouter:()=>({push:vi.fn()}),useSearchParams:()=>new URLSearchParams()}));
vi.mock('@/shell/access-context',()=>({useAccessContext:()=>({fingerprint:world.session ? 'current' : '',roles:['public']})}));
vi.mock('@/features/identity/session',()=>({useSession:()=>world.session,useSessionState:()=>world.session ? 'ready' : 'signed-out',
  signInHref:(next:string,locale:string)=>`/${locale}/account?next=${next}`,refreshSession:vi.fn()}));
vi.mock('@/features/brand-decisions/read',()=>({workspaceNamesRead:()=>({name:'names'})}));
vi.mock('@/lib/page-speed/arrival',()=>({AnswerArrival:({children}:{children:React.ReactNode})=>(
  <div data-page-answer="">{children}</div>)}));
vi.mock('./api',()=>({contextRead:()=>({name:'context'}),visitsRead:()=>({name:'mine'}),
  businessVisitsRead:()=>({name:'business'}),sendVisit:vi.fn()}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:(read:{name:string}|null)=>(
  {data:read ? world.answers[read.name] : undefined,error:read ? world.errors[read.name] ?? null : null,
    isError:Boolean(read && world.errors[read.name]),refetch:vi.fn()})}));

const visit = {schema_version:'appointments.v1',appointment_id:'visit-1',subject_id:'case-1',watch_id:'watch-1',
  organization_id:'business-1',revision:1,source_revision:2,policy_revision:1,assignment_revision:1,quote_id:null,
  quote_revision:null,purpose:'fit',civil_time:'2027-01-10T10:00',timezone:'Asia/Beirut',instant:'2027-01-10T08:00:00Z',
  duration_minutes:30,repeated_time_confirmed:false,state:'requested',business_name:'Example business'};
const binding = {actor_id:'person',subject_id:'case-1',watch_id:'watch-1',organization_id:'business-1',
  source_revision:2,policy_revision:1,assignment_revision:1,quote_id:null,quote_revision:null};
const signedIn = (roles:string[]=[]) => ({principal:{actor:{subject_id:'person'},
  organization_grants:roles.length ? [{organization_id:'business-1',roles}] : []}});
const draw = (page:React.ReactElement,locale:'en'|'ar') => renderToStaticMarkup(<LocaleContext value={locale}>{page}</LocaleContext>);

beforeEach(()=>{world.session = null;world.answers = {};world.errors = {};});

it.each(['en','ar'] as const)('invites a guest to sign in or choose a business in %s',locale=>{
  const html = draw(<Appointments/>,locale), t = locale === 'ar' ? ar : en;
  expect(html).toContain(t.title);expect(html.match(/<h1/g)).toHaveLength(1);
  expect(html).toContain(`/${locale}/account?next=/appointments`);
  expect(html).toContain(`/${locale}/services?purpose=servicing`);
  expect(html).not.toContain('<input');
});
it.each(['en','ar'] as const)('offers a Beirut time and shows that a request still waits in %s',locale=>{
  world.session = signedIn();world.answers = {context:{binding,business_name:'Example business'},mine:{items:[visit]}};
  const html = draw(<Appointments/>,locale), t = locale === 'ar' ? ar : en;
  expect(html).toContain('type="date"');expect(html).toContain(t.chooseTime);expect(html).toContain(t.send);
  expect(html).toContain(t.requested);expect(html).not.toContain(t.confirmed);
  expect(html).toContain(locale === 'ar' ? '١٠:٠٠' : '10:00');expect(html).toContain(`(${t.zone})`);
  expect(html).toContain('data-page-answer');
});
it('asks for a business before it shows a form',()=>{
  world.session = signedIn();world.answers = {context:{binding:null,business_name:null},mine:{items:[]}};
  const html = draw(<Appointments/>,'en');
  expect(html).toContain(en.needBusinessTitle);expect(html).not.toContain('type="date"');
});
it('keeps visits listed and cancellable when a new request cannot be offered',()=>{
  world.session = signedIn();world.answers = {mine:{items:[visit]}};world.errors = {context:new Error('down')};
  const html = draw(<Appointments/>,'en');
  expect(html).toContain(en.unavailableTitle);expect(html).toContain(en.requested);expect(html).toContain(en.cancel);
  expect(html).not.toContain('type="date"');
});
it.each([['2027-10-30T20:30:00Z','beforeChange'],['2027-10-30T21:30:00Z','afterChange']] as const)(
  'says which of two repeated clock times a visit is (%s)',(instant,which)=>{
  world.session = signedIn(['dealer']);
  world.answers = {business:{items:[{...visit,civil_time:'2027-10-30T23:30',instant,repeated_time_confirmed:true}]}};
  expect(draw(<BusinessAppointments/>,'en')).toContain(en[which]);
});
it('lets staff confirm a waiting request and hides the customer',()=>{
  world.session = signedIn(['dealer']);world.answers = {business:{items:[visit]}};
  const html = draw(<BusinessAppointments/>,'en');
  expect(html).toContain(en.confirm);expect(html).toContain(en.refuse);expect(html).not.toContain('case-1');
});
it('shows no requests to a signed-in customer',()=>{
  world.session = signedIn();
  const html = draw(<BusinessAppointments/>,'en');
  expect(html).toContain(en.staffOnlyTitle);expect(html).not.toContain(en.confirm);
});
