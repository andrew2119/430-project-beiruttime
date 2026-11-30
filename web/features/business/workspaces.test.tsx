import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { StaffWorkspace } from '@contracts/contracts-identity/businesses/workspace_v2';
import { staffWorkspaceFixture } from '../../../tests/lanes/L20/BUSINESS/workspace-fixtures';
import en from './en.json';
import ar from './ar.json';
const state = vi.hoisted(() => ({locale:'en'}));
vi.mock('@/shell/locale-context', () => ({useLocale:() => state.locale}));
vi.mock('@/features/identity/session', () => ({useSession:() => ({principal:{actor:{subject_id:'seller'}},access_token:'memory'})}));
vi.mock('@/shell/access-context', () => ({useAccessContext:() => ({fingerprint:'current'})}));
vi.mock('next/navigation', () => ({usePathname:() => '/business',useRouter:() => ({push:vi.fn()})}));
import { PossessionReviewControls, type PossessionReview } from './possession';
import { StaffEditor } from './membership';
const review:PossessionReview = {listing_id:'listing',watch_id:'watch',listing_revision:3,state:'pending',revision:4,assignment_revision:1,expires_at:null,
  submitted_at:'2026-11-17T10:00:00Z',reason:null,pending_reason:'possession_review_required',next_actor:'operator',next_review_at:null,can_issue:false,can_submit:false,
  seller_id:'test-seller',seller_name:'Test Seller',reviewer_id:null,reviewer_name:null,can_assign:true,can_assign_self:true,can_decide:false,evidence_available:false};
const workspace:StaffWorkspace = {organization_id:'selected-business',actor_id:'administrator',can_manage:true,ceiling_revision:2,ceiling:['business.records.read'],responsibilities_current:true,jobs:[{job_id:'active-job',responsible_id:'colleague',revision:5}],replacements:[{subject_id:'qualified-replacement',display_name:'Sample Replacement Nour',revision:2}],items:[],total:1000,page:1,page_size:25};
describe.each(['en','ar'])('private business forms in %s', locale => {
  it('offers assign to me first and then other reviewers by name', () => {
    state.locale=locale;const copy=locale==='ar'?ar:en;
    const reviewers=[{reviewer_id:'seller',name:'Own Seat'},{reviewer_id:'test-seller',name:'Listing Owner'},{reviewer_id:'colleague',name:'Other Reviewer'}];
    const html=renderToStaticMarkup(<PossessionReviewControls review={review} reviewers={reviewers} refresh={vi.fn()} />);
    expect(html).toContain('name="assignee"');expect(html).not.toContain('name="reviewer"');
    expect(html.indexOf(copy.assignToMe)).toBeGreaterThan(-1);expect(html.indexOf(copy.assignToMe)).toBeLessThan(html.indexOf('Other Reviewer'));
    expect(html).not.toContain('Own Seat');expect(html).not.toContain('Listing Owner');
    expect(html).toContain('Test Seller');expect(html).toContain(copy.notAssigned);
    expect(html).not.toContain('type="file"');expect(html).not.toContain('name="verdict"');
  });
  it('shows assigned review, reasoned verdict and protected evidence controls', () => {
    state.locale=locale;const copy=locale==='ar'?ar:en;
    const html=renderToStaticMarkup(<PossessionReviewControls review={{...review,can_assign:false,can_assign_self:false,can_decide:true,evidence_available:true,reviewer_id:'seller',reviewer_name:'Test Reviewer'}} refresh={vi.fn()} />);
    expect(html).toContain(copy.openEvidence);expect(html).not.toContain('name="reviewer"');
    expect(html).toContain('name="verdict"');expect(html).toContain('name="reason"');
    expect(html).toContain(copy.approved);expect(html).not.toContain(`value="suspended"`);
    expect(html).toContain('Test Reviewer');expect(html).not.toContain('type="file"');
  });
  it('says so when there is nobody to assign', () => {
    state.locale=locale;const copy=locale==='ar'?ar:en;
    const html=renderToStaticMarkup(<PossessionReviewControls review={{...review,can_assign_self:false}} refresh={vi.fn()} />);
    expect(html).toContain(copy.noReviewers);expect(html).not.toContain('name="assignee"');
  });
  it('denies all review controls when current permissions are absent', () => {
    state.locale=locale;const copy=locale==='ar'?ar:en;
    const html=renderToStaticMarkup(<PossessionReviewControls review={{...review,can_assign:false,can_assign_self:false}} refresh={vi.fn()} />);
    expect(html).toContain(copy.noAuthority);expect(html).not.toContain('<form');
  });
  it('offers only ordinary permissions within the ceiling and qualified replacements', () => {
    state.locale=locale;const copy=locale==='ar'?ar:en;
    const html=renderToStaticMarkup(<StaffEditor data={workspace} member={{subject_id:'colleague',display_name:'Sample Colleague Karim',email:'karim@example.test',revision:3,state:'active',ordinary:true,permissions:['business.records.read']}} refresh={vi.fn()} />);
    expect(html).toContain(copy.recordsRead);expect(html).not.toContain(copy.stockWrite);
    expect(html).not.toContain(copy.staffManage);expect(html).toContain('qualified-replacement');
    expect(html).toContain('name="replacement"');expect(html).toContain('value="suspend"');expect(html).toContain('value="remove"');
    expect(html).not.toContain('identity.membership.manage');
  });
  it('preserves mixed user text without interpreting it as markup', () => {
    state.locale=locale;
    const html=renderToStaticMarkup(<StaffEditor data={workspace} member={{subject_id:'colleague',display_name:'زميل Latin 😀 <private>',email:null,revision:3,state:'active',ordinary:true,permissions:[]}} refresh={vi.fn()} />);
    expect(html).toContain('زميل Latin 😀 &lt;private&gt;');
  });
});
it('keeps both translation dictionaries complete and identical in shape', () => {
  expect(Object.keys(en).sort()).toEqual(Object.keys(ar).sort());
  expect(Object.values(ar).every(value=>value.trim().length>0)).toBe(true);
});

it.each([0,1,1000])('uses bounded server pages for %i records without losing rows', total => {
  const records = new Set<string>();
  for (let page=1;page<=Math.max(1,Math.ceil(total/25));page++) {
    const answer = staffWorkspaceFixture(page,total);
    expect(answer.total).toBe(total);
    expect(answer.items.length).toBeLessThanOrEqual(25);
    answer.items.forEach(item => records.add(item.subject_id));
  }
  expect(records.size).toBe(total);
});
