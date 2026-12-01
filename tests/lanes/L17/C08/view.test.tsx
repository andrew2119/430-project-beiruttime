import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ locale: 'en', session: 'authenticated', data: null as unknown, denied: false, error: null as unknown, grants: ['brand'] }));
vi.mock('@/shell/locale-context', () => ({ useLocale: () => state.locale }));
vi.mock('@/shell/access-context', () => ({ useAccessContext: () => ({ fingerprint: 'scope-1' }) }));
vi.mock('@/features/identity/session', () => ({ useSessionState: () => state.session,
  useSession: () => state.session === 'authenticated' ? { principal: { organization_grants: state.grants.map(organization_id => ({ organization_id, permissions: ['business.jobs.write'], roles: [] })) } } : null }));
vi.mock('@/lib/page-speed/read', () => ({ usePageRead: () => ({ data: state.data, isError: state.denied || !!state.error, error: state.error ?? (state.denied ? new ApiError(403, 'denied', '') : null), isLoading: false }) }));
vi.mock('@/features/brand-assessment/api', () => ({ assessmentRead: vi.fn(), submit: vi.fn(), lookupOperation: vi.fn(), jobsRead: vi.fn() }));
import { ApiError } from '../../../../web/lib/api/client';
import { AssessmentView, AssessmentForm, SavedAssessment, reconcileAssessment } from '../../../../web/features/brand-assessment/view';
import { words } from '../../../../web/features/brand-assessment/copy';

describe('Assessment page', () => {
  it.each(['en', 'ar'] as const)('mounts the functional request form in %s', locale => {
    state.locale = locale; state.session = 'authenticated';
    const html = renderToStaticMarkup(<AssessmentView/>);
    expect(html).toContain(words[locale].request);
    expect(html).toContain(words[locale].open);
    expect(html).toContain('<input');
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).not.toContain('<main');
  });
  it('clears private fields behind denied access', () => {
    state.session = 'signed-out';
    const html = renderToStaticMarkup(<AssessmentView/>);
    expect(html).toContain(words.ar.denied);
    expect(html).not.toContain('<input');
    state.session = 'authenticated';
  });
  it('denies a member with no assessment grant in any business', () => {
    state.locale = 'en'; state.grants = [];
    const html = renderToStaticMarkup(<AssessmentView/>);
    expect(html).toContain(words.en.denied);
    expect(html).not.toContain('<input');
    state.grants = ['brand'];
  });
  it.each(['en', 'ar'] as const)('asks which business when the member works for several in %s', locale => {
    state.locale = locale; state.grants = ['brand-one', 'brand-two'];
    const html = renderToStaticMarkup(<AssessmentView/>);
    expect(html).toContain(words[locale].business);
    expect(html).toContain('<input');
    state.grants = ['brand'];
  });
  it('embeds a job form without its own page heading or request field', () => {
    state.locale = 'en'; state.denied = false;
    state.data = { state: 'assessed', current_scope: { base_id: 'job-base', caliber_id: 'job-caliber', option_snapshots: [] },
      assessment_id: 'job-record', assessment_revision: 1, assessor_id: 'job-assessor', limitations: 'job-findings',
      next_actor: 'job-actor', responsible_operator_id: 'job-operator', operation_id: 'job-action', pending_reason: 'catalog_receipt',
      next_review_at: '2026-11-20T10:00:00+00:00', escalation_at: '2026-11-21T10:00:00+00:00' };
    const html = renderToStaticMarkup(<AssessmentForm organizationId="brand" initialSubject="request-1" embedded/>);
    expect(html).toContain('job-findings');
    for (const stored of ['job-base', 'job-caliber', 'job-record', 'job-assessor', 'job-actor', 'job-operator', 'job-action',
      '2026-11-20T10', '2026-11-21T10']) expect(html).not.toContain(stored);
    expect(html).not.toContain('<h1');
    expect(html).not.toContain(words.en.open);
    state.data = null;
  });
  it('conceals a retained private record when current record access is denied', () => {
    state.data = { state: 'assessed', current_scope: { base_id: 'private-base', caliber_id: 'private-caliber', option_snapshots: [] }, limitations: 'private-findings' };
    state.denied = true; state.locale = 'ar';
    const html = renderToStaticMarkup(<AssessmentForm organizationId="brand"/>);
    expect(html).toContain(words.ar.denied);
    for (const value of ['private-base', 'private-findings', '<input', '<textarea']) expect(html).not.toContain(value);
    state.denied = false; state.data = null;
  });
  it.each(['en', 'ar'] as const)('offers retained pending recovery on a fresh form in %s', locale => {
    state.locale = locale; state.denied = false;
    state.data = { subject_id: 'request', operation_id: 'retained-operation', state: 'correction_pending',
      pending_reason: 'catalog_receipt', next_actor: 'catalog' };
    const first = renderToStaticMarkup(<AssessmentForm organizationId="brand"/>);
    const remounted = renderToStaticMarkup(<AssessmentForm organizationId="brand"/>);
    for (const html of [first, remounted]) {
      expect(html).toContain('retained-operation');
      expect(html).toContain(words[locale].pendingBody);
      expect(html).toContain(words[locale].retry);
    }
    state.data = null;
  });
  it.each(['en', 'ar'] as const)('wraps maximum permitted follow-up and action references in %s', locale => {
    state.locale = locale; state.denied = false;
    const responsible = 'r'.repeat(100), operation = 'o'.repeat(100);
    state.data = { subject_id: 'request', operation_id: operation, state: 'correction_pending',
      responsible_operator_id: responsible, pending_reason: 'catalog_receipt', next_actor: 'catalog' };
    const html = renderToStaticMarkup(<AssessmentForm organizationId="brand"/>);
    for (const reference of [responsible, operation]) {
      expect(html).toContain(`<p class="bt-text">${words[locale][reference === responsible ? 'next' : 'operation']}: <bdi>${reference}</bdi></p>`);
    }
    state.data = null;
  });
  it('renders persisted attributed findings separately' , () => {
    state.locale = 'en';
    const html = renderToStaticMarkup(<SavedAssessment current={{ assessment_id: 'record-1', assessment_revision: 1, assessor_id: 'person-1', feasibility: 'feasible', parts: ['spring'], limitations: 'Fit measured', lead_time_basis: 'Supplier confirmed' } as never}/>);
    for (const value of ['record-1', 'person-1', 'spring', 'Fit measured', 'Supplier confirmed', 'Feasible']) expect(html).toContain(value);
  });
  it.each(['en', 'ar'] as const)('shows maximum permitted saved findings in their wrapping list in %s', locale => {
    state.locale = locale;
    const parts = Array.from({ length: 50 }, (_, index) => `${index}`.padEnd(300, 'x'));
    const limitations = 'قيدABC😀'.repeat(500).slice(0, 4000);
    const basis = 'x'.repeat(2000);
    const assessor = 'p'.repeat(100);
    const html = renderToStaticMarkup(<SavedAssessment current={{ assessment_id: 'a'.repeat(100),
      assessment_revision: 1, assessor_id: assessor, parts, limitations, lead_time_basis: basis } as never}/>);
    expect(html).toContain('class="bt-assessment-scope"');
    for (const value of [...parts, limitations, basis, assessor]) expect(html).toContain(value);
  });
  // Regression (inbox 173 A): staff opening a sent request with no linked watch or people saw a bare "Access denied".
  it.each([['en', 'Waiting for the watch and people'], ['ar', 'بانتظار الساعة والأشخاص']] as const)(
    'tells a brand member the request awaits its watch and people instead of denying access in %s', (locale, title) => {
      state.locale = locale; state.error = new ApiError(409, 'awaiting_people', '');
      const html = renderToStaticMarkup(<AssessmentForm organizationId="brand" initialSubject="request-1" embedded/>);
      expect(html).toContain(title);
      expect(html).not.toContain(words[locale].denied);
      expect(html).not.toContain(words[locale].unavailable);
      state.error = null;
    });
  it('has complete parallel recovery and action text', () => {
    expect(Object.keys(words.en).sort()).toEqual(Object.keys(words.ar).sort());
    for (const text of Object.values(words.ar)) expect(text.trim().length).toBeGreaterThan(0);
  });
});

describe('Saved assessment reconciliation', () => {
  const saved = { subject_id: 'request', organization_id: 'brand', actor_id: 'person', watch_id: 'watch',
    request_revision: 1, capability_revision: 1, assignment_revision: 1, revision: 2,
    operation_id: 'stable-operation', state: 'assessed', assessment_id: 'private-assessment',
    limitations: 'private-findings' };
  it.each(['current_request_revision', 'current_capability_revision'])(
    'conceals saved findings after %s changes', field => {
      const fresh = { ...saved, revision: 1, state: 'revised', assessment_id: undefined,
        limitations: undefined, [field]: 2 };
      const current = reconcileAssessment(saved as never, fresh as never);
      expect(current).toBe(fresh);
      expect(saved.operation_id).toBe('stable-operation');
      const html = renderToStaticMarkup(<SavedAssessment current={current!}/>);
      expect(html).not.toContain('private-assessment');
      expect(html).not.toContain('private-findings');
    });
  it('keeps a newer saved response only while source bindings match', () => {
    expect(reconcileAssessment(saved as never, { ...saved, revision: 1 } as never)).toBe(saved);
    const fresh = { ...saved, revision: 3, assignment_revision: 2, assessment_id: undefined };
    expect(reconcileAssessment(saved as never, fresh as never)).toBe(fresh);
  });
});

describe('Sending the quote from a recorded assessment', () => {
  // Pricing prices a brand request against Catalog's request at its revision and a feasible current
  // assessment of it (services/pricing/modules/brand-quotes/routes.py, GET /v1/brand-quotes/context), and the
  // quote page opens its form from exactly those four values plus the business it acts for
  // (web/app/(brand-quotes)/brand-quotes/page.tsx and useQuoteScope). Without this link no page leads there.
  const recorded = { subject_id: 'request-7', organization_id: 'brand-9', actor_id: 'person', watch_id: 'watch',
    request_revision: 3, current_request_revision: 4, capability_revision: 1, assignment_revision: 1, revision: 2,
    state: 'assessed', assessment_id: 'assessment-5', assessment_revision: 2, feasibility: 'feasible',
    limitations: 'none', lead_time_basis: 'two weeks' };
  const label = { en: 'Send a quote', ar: 'إرسال عرض سعر' } as const;
  it.each(['en', 'ar'] as const)('links a feasible recorded assessment to its quote form in %s', locale => {
    state.locale = locale; state.denied = false; state.data = recorded;
    const html = renderToStaticMarkup(<AssessmentForm organizationId="brand-9" initialSubject="request-7" embedded/>);
    const href = `/${locale}/brand-quotes?${new URLSearchParams({ source_id: 'request-7', source_revision: '4',
      assessment_id: 'assessment-5', assessment_revision: '2', organization_id: 'brand-9' })}`;
    expect(html).toContain(`href="${href.replaceAll('&', '&amp;')}"`);
    expect(html).toContain(label[locale]);
    state.data = null;
  });
  it.each(['incompatible', 'parts_unavailable', 'manual', undefined])('offers no quote for an assessment that is %s', feasibility => {
    state.locale = 'en'; state.denied = false; state.data = { ...recorded, feasibility };
    expect(renderToStaticMarkup(<AssessmentForm organizationId="brand-9" initialSubject="request-7" embedded/>)).not.toContain('brand-quotes');
    state.data = { ...recorded, assessment_id: undefined, assessment_revision: undefined };
    expect(renderToStaticMarkup(<AssessmentForm organizationId="brand-9" initialSubject="request-7" embedded/>)).not.toContain('brand-quotes');
    state.data = null;
  });
});
