import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../pricing/quote-en.json';
import ar from '../pricing/quote-ar.json';

const state=vi.hoisted(()=>({locale:'en',context:null as Record<string,unknown>|null}));
vi.mock('@tanstack/react-query',()=>({
  useQuery:()=>({data:state.context,isPending:false,isError:false,isFetching:false,error:null,refetch:vi.fn()}),
  useMutation:()=>({isSuccess:false,isPending:false,error:null,mutate:vi.fn(),reset:vi.fn()}),
  useQueryClient:()=>({invalidateQueries:vi.fn()}),
}));
vi.mock('@/features/identity/session',()=>({useSession:()=>({access_fingerprint:'sample-brand'}),useSessionState:()=>({}),refreshSession:vi.fn(),authenticatedRequest:vi.fn()}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>state.locale}));
vi.mock('@/shell/foundation/page',()=>({
  PageFrame:({children}:{children:ReactNode})=>createElement('section',null,children),
  PageBody:({children}:{children:ReactNode})=>createElement('div',null,children),
  PageHeader:()=>null,
}));
vi.mock('@/features/pricing/shared',()=>({SignInWall:()=>null}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:()=>({isPending:true,refetch:vi.fn()})}));
import { Issue } from './page';

const id=(number:number)=>`00000000-0000-4000-8000-${String(number).padStart(12,'0')}`;
const context=(current_quote:unknown)=>({source_id:id(1),source_revision:1,assessment_id:id(2),assessment_revision:1,currency:'USD',diagnosis:'Sample assessed scope',
  lines:[{id:id(3),label:'Sample dial',kind:'part',mandatory:true}],current_quote});
const render=()=>renderToStaticMarkup(createElement(Issue,{kind:'brand',contextQuery:'source_id='+id(1),suffix:'?organization_id='+id(4),onSaved:()=>{}}));

// Regression (inbox 175): staff reopening a request whose quote was sent or accepted got a blank second Send a quote form.
describe('reopening a brand request whose quote was already sent',()=>{
  beforeEach(()=>{state.locale='en';});
  it.each([
    ['issued',en.quoteSentIssued],
    ['accepted',en.quoteSentAccepted],
  ])('shows the %s quote instead of a second send form',(quoteState,copy)=>{
    state.context=context({id:id(5),revision:2,state:quoteState,expires_at:quoteState==='issued'?'2026-12-01T10:15:00Z':null});
    const html=render();
    expect(html).not.toContain('<form');
    expect(html).toContain(en.quoteSentTitle);
    expect(html).toContain(copy.replace('{revision}','2').replace(/'/g,'&#x27;'));
  });
  it('writes the sent revision in Arabic digits on the Arabic page',()=>{
    state.locale='ar';state.context=context({id:id(5),revision:2,state:'accepted',expires_at:null});
    expect(render()).toContain(ar.quoteSentAccepted.replace('{revision}','٢'));
  });
  it('still offers the send form when no quote stands for this assessment',()=>{
    state.context=context(null);
    const html=render();
    expect(html).toContain('<form');
    expect(html).not.toContain(en.quoteSentTitle);
  });
});
