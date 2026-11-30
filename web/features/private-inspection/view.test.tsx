import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(()=>({locale:'en' as 'en'|'ar',roles:[] as string[],permissions:[] as string[],data:undefined as unknown}));
const pageRead = vi.hoisted(()=>vi.fn(()=>({data:state.data,error:null,isPending:false,isFetching:false,refetch:vi.fn()})));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>state.locale}));
vi.mock('@/features/identity/session',()=>({useSession:()=>({access_fingerprint:'scope',principal:{roles:state.roles,permissions:state.permissions}}),useSessionState:()=>'authenticated',refreshSession:vi.fn(),authenticatedRequest:vi.fn()}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:pageRead}));
vi.mock('@tanstack/react-query',async original=>({...await original<object>(),useQueryClient:()=>({cancelQueries:vi.fn(),removeQueries:vi.fn()})}));
import InspectionView, { AssignedList, InspectionForm, OutcomeCard } from './view';
import { authenticatedRequest } from '@/features/identity/session';
import { deriveResult, onlyEvidenceAdded, outcomeRead, PERMISSION, sameWorkspace, type Assignment, type Outcome, type Workspace } from './api';
import { copy } from './copy';

const assignment = (custody_state:Assignment['custody_state'],extra:Partial<Assignment> = {}):Assignment=>({
  subject_id:`subject-${custody_state}`,order_id:'order-1',watch_id:'abcdef12-0000-4000-8000-000000000001',listing_id:null,watch_title:null,
  custody_state,assigned_at:'2026-11-29T09:00:00Z',state:null,revision:0,evidence_count:0,...extra,
});
const workspace:Workspace = {
  schema_version:'private-inspection.v1',subject_id:'subject-1',watch_id:'watch-1',watch_revision:1,actor_id:'expert-1',organization_id:null,
  assignment_revision:1,quote_id:'quote-1',quote_revision:1,policy_revision:1,source_revision:1,expected_revision:0,
  custody_receipt_id:'receipt-1',checklist_revision:1,evidence_refs:['file-1'],current_state:null,
};
const markup = (html:string,tag:string)=>html.match(new RegExp(`<${tag}\\b`,'g'))?.length ?? 0;
beforeEach(()=>{ state.locale='en';state.roles=[];state.permissions=[];state.data=undefined;pageRead.mockClear(); });

describe('inspection entry',()=>{
  it.each(['en','ar'] as const)('sends an account without inspection access elsewhere and reads nothing in %s',locale=>{
    state.locale=locale;state.roles=['buyer'];
    const html=renderToStaticMarkup(<InspectionView/>);
    expect(html).toContain(copy[locale].denied);
    expect(html).toContain(`href="/${locale}/watches"`);
    expect(html).not.toMatch(/<(form|input|textarea|select|button)\b/);
    expect(html).not.toContain(`/${locale}/operations/`);
    expect(pageRead).not.toHaveBeenCalled();
  });
  it.each(['en','ar'] as const)('shows an operator without it the operations tabs and the seller checks next in %s',locale=>{
    state.locale=locale;state.roles=['operator'];
    const html=renderToStaticMarkup(<InspectionView/>);
    expect(html).toContain(copy[locale].openVerification);
    expect(html).toContain(`href="/${locale}/operations/verification"`);
    expect(html).toMatch(new RegExp(`<a[^>]*aria-current="page"[^>]*href="/${locale}/operations/inspections"`));
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(pageRead).not.toHaveBeenCalled();
  });
  it('asks for no typed reference from an assigned expert',()=>{
    state.roles=['operator'];state.permissions=[PERMISSION];state.data={schema_version:'private-inspection.v1',items:[],next_offset:null};
    const html=renderToStaticMarkup(<InspectionView/>);
    expect(html).toContain(copy.en.empty);
    expect(html).not.toMatch(/<(input|textarea|select)\b/);
  });
});

describe('assigned list',()=>{
  const list = ()=>renderToStaticMarkup(<AssignedList access="scope" offset={0} open={()=>{}} deny={()=>{}} next={()=>{}}/>);
  it.each(['en','ar'] as const)('opens only a watch the expert holds in %s',locale=>{
    state.locale=locale;
    state.data={schema_version:'private-inspection.v1',next_offset:null,items:[
      assignment('awaiting_handover'),assignment('with_expert',{watch_title:'Sample watch',evidence_count:2}),assignment('returned',{state:'passed',revision:1}),
    ]};
    const html=list();
    expect(html).toContain('Sample watch');
    expect(html).toContain(`<bdi>${copy[locale].watch}</bdi>`);
    expect(html,'no raw reference stands in for a name').not.toContain('abcdef12');
    expect(html).toContain(copy[locale].opensAfter);
    expect(html).toContain(copy[locale].closed);
    expect(markup(html,'button')).toBe(1);
    expect(html).toContain(copy[locale].open);
  });
  it('offers the next page only when the server has one',()=>{
    state.data={schema_version:'private-inspection.v1',next_offset:20,items:[assignment('returned')]};
    expect(list()).toContain(copy.en.next);
    state.data={schema_version:'private-inspection.v1',next_offset:null,items:[assignment('returned')]};
    expect(list()).not.toContain(copy.en.next);
  });
});

describe('findings form',()=>{
  const form = (value:Workspace)=>renderToStaticMarkup(<InspectionForm access="scope" workspace={value} available refresh={()=>{}} deny={()=>{}} freeze={()=>{}} done={()=>{}}/>);
  it.each(['en','ar'] as const)('picks every check result from a shared choice row, never a dropdown, in %s',locale=>{
    state.locale=locale;
    const html=form(workspace);
    expect(html.match(/role="radiogroup"/g)).toHaveLength(4);
    expect(html.match(/role="radio"/g)).toHaveLength(12);
    expect(markup(html,'select')).toBe(0);
    for (const label of [copy[locale].identity,copy[locale].movement,copy[locale].case,copy[locale].provenance,copy[locale].passed,copy[locale].failed,copy[locale].inconclusive]) expect(html).toContain(label);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled=""/);
  });
  it('asks for evidence before a result can be recorded',()=>{
    expect(form({...workspace,evidence_refs:[]})).toContain(copy.en.missing);
    expect(form(workspace)).not.toContain(copy.en.missing);
  });
});

describe('outcome',()=>{
  const failed:Outcome = {operation_id:'operation-1',state:'failed',revision:1,recorded_at:'2026-11-29T10:00:00Z',
    buyer_handover_blocked:true,seller_payout_blocked:true,seller_charge_required:true,buyer_watch_price_refund_ready:true,
    refundable_watch_price_minor:400000,charge_amount_minor:20000,currency:'USD',return_blocked:true,next_review_at:null,pending_reason:'collection_unavailable'};
  const card = (state:Outcome['state'])=>renderToStaticMarkup(<OutcomeCard access="scope" subject="subject-1" revision={1} state={state} deny={()=>{}}/>);
  it.each(['failed','passed','inconclusive'] as const)('asks about the return only after a failed result: %s',async verdict=>{
    await outcomeRead('scope','subject-1',1,verdict).ask(new AbortController().signal);
    expect(vi.mocked(authenticatedRequest).mock.lastCall?.[0]).toMatch(verdict === 'failed' ? /\/subject-1\/return-readiness$/ : /\/subject-1\/current$/);
  });
  it.each(['en','ar'] as const)('says whether a failed watch may go back in %s',locale=>{
    state.locale=locale;
    state.data=failed;
    expect(card('failed')).toContain(copy[locale].returnWaiting);
    state.data={...failed,pending_reason:'collection_or_custody_pending'};
    expect(card('failed')).toContain(copy[locale].returnPending);
    state.data={...failed,return_blocked:false,pending_reason:null};
    expect(card('failed')).toContain(copy[locale].returnReady);
  });
});

describe('review binding',()=>{
  it('derives the overall result from the four checks',()=>{
    expect(deriveResult(['passed','passed','passed','passed'])).toBe('passed');
    expect(deriveResult(['passed','inconclusive','passed','passed'])).toBe('inconclusive');
    expect(deriveResult(['inconclusive','failed','passed','passed'])).toBe('failed');
  });
  it('keeps the findings when only evidence was added and starts again for any other change',()=>{
    const added={...workspace,evidence_refs:['file-1','file-2']};
    expect(sameWorkspace(workspace,{...workspace})).toBe(true);
    expect(onlyEvidenceAdded(workspace,added)).toBe(true);
    expect(onlyEvidenceAdded(added,workspace)).toBe(false);
    expect(onlyEvidenceAdded(workspace,{...added,watch_revision:2})).toBe(false);
    expect(onlyEvidenceAdded(workspace,workspace)).toBe(false);
  });
});
