import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/client';
const world=vi.hoisted(()=>({locale:'en' as 'en'|'ar',session:null as unknown,answers:{} as Record<string,unknown>,errors:{} as Record<string,Error>}));
vi.mock('next/navigation',()=>({useRouter:()=>({push:vi.fn()}),useSearchParams:()=>new URLSearchParams()}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>world.locale}));
vi.mock('@/shell/access-context',()=>({useAccessContext:()=>({fingerprint:world.session?'current':''})}));
vi.mock('@/features/identity/session',()=>({useSession:()=>world.session,useSessionState:()=>world.session?'ready':'signed-out',
  signInHref:(next:string,locale:string)=>`/${locale}/account?next=${next}`,authenticatedRequest:vi.fn()}));
vi.mock('@/features/brand-decisions/read',()=>({workspaceNamesRead:()=>({name:'names'})}));
vi.mock('@/lib/page-speed/arrival',()=>({AnswerArrival:({children}:{children:React.ReactNode})=>(
  createElement('div',{'data-page-answer':''},children))}));
vi.mock('./api',()=>({businessCleaningRead:()=>({name:'business'}),sendBusinessCleaning:vi.fn()}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:(read:{name:string}|null)=>(
  {data:read?world.answers[read.name]:undefined,error:read?world.errors[read.name]??null:null,isError:Boolean(read&&world.errors[read.name]),refetch:vi.fn()})}));
import BusinessCleaning from './business';
import { businessCopy } from './business-copy';
import { priceOf, quoteCommand, refusalOf, stageOf, type BusinessRequest } from './business-quote';

const draft={process:'Hand wipe',limitations:'Scratches stay',lead_time:'One week',terms:'Paid before work',price:'40.50'};
const quote={quote_id:'quote-1',quote_revision:1,assessor_id:'person',approved:false,process:'Hand wipe',limitations:'Scratches stay',lead_time:'One week',terms:'Paid before work',price_minor:4050};
const item:BusinessRequest={request_id:'request-1',revision:2,state:'requested',areas:['case','bracelet'],condition:'Light marks',preservation_limits:'Leave the dial',submitted_at:'2027-01-10T08:00:00Z',quote:null};
const signedIn=(roles:string[])=>({principal:{actor:{subject_id:'person'},organization_grants:roles.length?[{organization_id:'business-1',roles}]:[]}});
const draw=()=>renderToStaticMarkup(createElement(BusinessCleaning));
const answer=(items:BusinessRequest[],viewer='person')=>{world.session=signedIn(['dealer']);world.answers={business:{viewer_id:viewer,offers:true,items}};};
beforeEach(()=>{world.locale='en';world.session=null;world.answers={};world.errors={};});

it.each(['en','ar'] as const)('sends a guest to sign in and shows no request in %s',locale=>{
  world.locale=locale;
  const html=draw(),t=businessCopy[locale];
  expect(html).toContain(`/${locale}/account?next=/business/cleaning`);expect(html).toContain(t.staffOnly);expect(html.match(/<h1/g)).toHaveLength(1);
});
it('shows nothing to a signed-in customer',()=>{
  world.session=signedIn([]);
  expect(draw()).toContain(businessCopy.en.staffOnlyTitle);
});
it.each(['en','ar'] as const)('asks for a quote on a new request in %s',locale=>{
  world.locale=locale;answer([item]);
  const html=draw(),t=businessCopy[locale];
  expect(html).toContain(t.needsQuote);expect(html).toContain(t.noPolish);expect(html).toContain(t.sendQuote);
  expect(html).toContain('<bdi>Light marks</bdi>');expect(html).toContain('data-page-answer');expect(html).not.toContain('request-1');
});
it('does not let the person who wrote a quote approve it',()=>{
  answer([{...item,quote}]);
  const html=draw();
  expect(html).toContain(businessCopy.en.waitSecond);expect(html).not.toContain(businessCopy.en.approve);expect(html).toContain('40.50');
});
it('offers approval to a second person',()=>{
  answer([{...item,quote}],'someone-else');
  expect(draw()).toContain(businessCopy.en.approve);
});
it('leaves an accepted request unchangeable',()=>{
  answer([{...item,state:'accepted',quote:{...quote,approved:true}}]);
  const html=draw();
  expect(html).toContain(businessCopy.en.acceptedNote);expect(html).not.toContain(businessCopy.en.rewrite);expect(html).not.toContain(businessCopy.en.sendQuote);
});
it.each(['en','ar'] as const)('says why nothing arrives when the profile does not list cleaning in %s',locale=>{
  world.locale=locale;world.session=signedIn(['dealer']);world.answers={business:{viewer_id:'person',offers:false,items:[]}};
  const html=draw(),t=businessCopy[locale];
  expect(html).toContain(t.notOffered);expect(html).toContain(`href="/${locale}/services"`);expect(html).not.toContain(t.noneTitle);
});
it('says plainly when the role has no access',()=>{
  world.session=signedIn(['dealer']);world.errors={business:new ApiError(403,'access_denied','r')};
  expect(draw()).toContain(businessCopy.en.noAccess);
});
it('builds a quote only from complete details and an exact dollar price',()=>{
  expect(quoteCommand(item,draft,()=>'new')).toEqual({kind:'quote',request_id:'request-1',body:{quote_id:'new',request_revision:2,
    process:'Hand wipe',limitations:'Scratches stay',lead_time:'One week',terms:'Paid before work',price_minor:4050}});
  expect(quoteCommand(item,{...draft,terms:'  '},()=>'new')).toBeNull();
  expect(quoteCommand(item,{...draft,price:'40.505'},()=>'new')).toBeNull();
  expect(priceOf('٤٠٫٥٠')).toBe(4050);expect(priceOf('10000000000')).toBeNull();
});
it('names each stage',()=>{
  expect([item,{...item,quote},{...item,quote:{...quote,approved:true}},{...item,state:'accepted' as const,quote}].map(stageOf))
    .toEqual(['needsQuote','needsApproval','quoted','accepted']);
});
it('keeps an unanswered change open and explains a refusal',()=>{
  const t=businessCopy.en;
  expect(refusalOf(t,new Error('offline'))).toBeNull();
  expect(refusalOf(t,new ApiError(503,'unavailable','r'))).toBeNull();
  expect(refusalOf(t,new ApiError(429,'rate_limited','r'))).toBeNull();
  expect(refusalOf(t,new ApiError(409,'second_person_required','r'))).toBe(t.second);
  expect(refusalOf(t,new ApiError(422,'invalid_request','r'))).toBe(t.failed);
});
it('has the same words in both languages',()=>{
  expect(Object.keys(businessCopy.ar)).toEqual(Object.keys(businessCopy.en));
});
