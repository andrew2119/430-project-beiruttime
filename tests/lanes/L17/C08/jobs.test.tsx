import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ locale: 'en', grants: [['brand', ['business.jobs.write']]] as [string, string[]][], page: {} as Record<string, unknown>, fingerprint: 'scope-1' as string | null }));
vi.mock('@/shell/locale-context', () => ({ useLocale: () => state.locale }));
vi.mock('@/shell/access-context', () => ({ useAccessContext: () => ({ fingerprint: state.fingerprint }) }));
vi.mock('@/features/identity/session', () => ({ useSessionState: () => 'authenticated',
  useSession: () => ({ principal: { organization_grants: state.grants.map(([organization_id, permissions]) => ({ organization_id, permissions, roles: [] })) } }) }));
vi.mock('@/lib/page-speed/read', () => ({ usePageRead: () => ({ isPending: false, isError: false, isFetching: false, error: null, refetch: vi.fn(), ...state.page }) }));
vi.mock('@/features/brand-assessment/api', () => ({ assessmentRead: vi.fn(), submit: vi.fn(), lookupOperation: vi.fn(), jobsRead: vi.fn() }));
import { ApiError } from '../../../../web/lib/api/client';
import { BusinessJobs, JobsList } from '../../../../web/features/brand-assessment/jobs';
import { words } from '../../../../web/features/brand-assessment/copy';

const jobs = { kinds: ['assessment', 'intake'], next_cursor: 'next', items: [
  { kind: 'assessment', id: 'request-1', reference: 'request-1', status: 'claimed', date: '2026-11-20T10:00:00+00:00' },
  { kind: 'intake', id: 'intake-1', reference: 'order-1', status: 'awaiting_intake', date: '2026-11-19T10:00:00+00:00' }] };

describe('Business jobs list', () => {
  it.each(['en', 'ar'] as const)('lists each job by kind, status, reference and date in %s', locale => {
    state.locale = locale; state.page = { data: jobs };
    const html = renderToStaticMarkup(<JobsList fingerprint="scope-1" business="brand"/>);
    const t = words[locale];
    for (const text of [t.jobsNoName, t.kindAssessment, t.kindIntake, t.claimed, t.awaiting_intake, t.more, t.refresh]) expect(html).toContain(text);
    expect(html).toContain('<bdi>request-1</bdi>');
    expect(html).toContain('<bdi>order-1</bdi>');
    expect(html).toContain('<time dateTime="2026-11-20T10:00:00+00:00">');
    expect(html.match(/aria-expanded="false"/g)).toHaveLength(1);
    expect(html).not.toContain(t.previous);
    expect(html).not.toContain('bt-assessment-embedded');
  });
  it('shows no name for any customer, only the reference', () => {
    state.locale = 'en'; state.page = { data: jobs };
    const html = renderToStaticMarkup(<JobsList fingerprint="scope-1" business="brand"/>);
    expect(html).toContain(words.en.jobsNoName);
    expect(html).not.toMatch(/customer_name|Customer:/);
  });
  it.each(['en', 'ar'] as const)('says plainly when there are no open jobs in %s', locale => {
    state.locale = locale; state.page = { data: { items: [], next_cursor: null, kinds: ['intake'] } };
    const html = renderToStaticMarkup(<JobsList fingerprint="scope-1" business="brand"/>);
    expect(html).toContain(words[locale].jobsEmpty);
    expect(html).not.toContain(words[locale].more);
  });
  it.each(['en', 'ar'] as const)('names only the kinds the caller can see when the list is empty in %s', locale => {
    // Regression for round 03: a dealer, who sees intake requests only, was told there were no open assessments either.
    state.locale = locale;
    const empty = (kinds: string[]) => {
      state.page = { data: { items: [], next_cursor: null, kinds } };
      return renderToStaticMarkup(<JobsList fingerprint="scope-1" business="brand"/>);
    };
    const t = words[locale];
    const dealer = empty(['intake']);
    expect(dealer).toContain(t.jobsEmptyIntake);
    expect(dealer).not.toContain(t.jobsEmptyBody);
    expect(dealer).not.toContain(t.jobsEmptyAssessment);
    expect(empty(['assessment'])).toContain(t.jobsEmptyAssessment);
    expect(empty(['assessment', 'intake'])).toContain(t.jobsEmptyBody);
  });
  it.each(['en', 'ar'] as const)('ends with accepted work that opens on the work page for the same business in %s', locale => {
    // Accepted Orders jobs come after assessments and intake, and each opens on the work page for the same business.
    state.locale = locale;
    state.page = { data: { kinds: ['assessment', 'intake', 'work'], next_cursor: null, items: [...jobs.items,
      { kind: 'work', id: 'job-1', reference: 'job-1', status: 'work_awaiting_payment', date: '2026-11-18T10:00:00+00:00' }] } };
    const html = renderToStaticMarkup(<JobsList fingerprint="scope-1" business="brand 1"/>);
    const t = words[locale];
    for (const text of [t.kindWork, t.work_awaiting_payment, t.openWork]) expect(html).toContain(text);
    expect(html).toContain('href="/business/work?organization_id=brand%201&amp;job=job-1"');
    expect(html.match(/aria-expanded="false"/g)).toHaveLength(1);
  });
  it.each(['en', 'ar'] as const)('names accepted work in the empty message only when the caller sees it in %s', locale => {
    state.locale = locale;
    const empty = (kinds: string[]) => {
      state.page = { data: { items: [], next_cursor: null, kinds } };
      return renderToStaticMarkup(<JobsList fingerprint="scope-1" business="brand"/>);
    };
    const t = words[locale];
    const dealer = empty(['intake', 'work']);
    expect(dealer).toContain(`${t.jobsEmptyIntake} ${t.jobsEmptyWorkToo}`);
    expect(dealer).not.toContain(t.jobsEmptyAssessment);
    expect(empty(['work'])).toContain(t.jobsEmptyWork);
    expect(empty(['work'])).not.toContain(t.jobsEmptyBody);
    expect(empty(['assessment', 'intake', 'work'])).toContain(`${t.jobsEmptyBody} ${t.jobsEmptyWorkToo}`);
    expect(empty(['intake'])).not.toContain(t.jobsEmptyWorkToo);
  });
  it.each([401, 403])('hides every job behind a %s answer', status => {
    state.locale = 'ar'; state.page = { isError: true, error: new ApiError(status, 'forbidden', ''), data: jobs };
    const html = renderToStaticMarkup(<JobsList fingerprint="scope-1" business="brand"/>);
    expect(html).toContain(words.ar.jobsDenied);
    expect(html).not.toContain('request-1');
  });
  it('offers a retry when the list cannot be confirmed', () => {
    state.locale = 'en'; state.page = { isError: true, error: new ApiError(503, 'unavailable', '') };
    const html = renderToStaticMarkup(<JobsList fingerprint="scope-1" business="brand"/>);
    expect(html).toContain(words.en.jobsUnavailable);
    expect(html).toContain(words.en.retry);
  });
  it('announces loading before the first page', () => {
    state.locale = 'en'; state.page = { isPending: true };
    expect(renderToStaticMarkup(<JobsList fingerprint="scope-1" business="brand"/>)).toContain(words.en.jobsLoading);
  });
});

describe('Business jobs section', () => {
  it('stays away for a member with no job or records grant', () => {
    state.grants = [['brand', ['catalog.read']]]; state.page = { data: jobs };
    expect(renderToStaticMarkup(<BusinessJobs/>)).toBe('');
    state.grants = [['brand', ['business.jobs.write']]];
  });
  it('stays away without a current access fingerprint', () => {
    state.fingerprint = null; state.page = { data: jobs };
    expect(renderToStaticMarkup(<BusinessJobs/>)).toBe('');
    state.fingerprint = 'scope-1';
  });
  it.each(['en', 'ar'] as const)('asks which business only when there are several in %s', locale => {
    state.locale = locale; state.page = { data: jobs };
    state.grants = [['brand', ['business.jobs.write']]];
    const label = `>${words[locale].business}<`;
    const single = renderToStaticMarkup(<BusinessJobs/>);
    expect(single).toContain(`<h2>${words[locale].jobs}</h2>`);
    expect(single).not.toContain(label);
    state.grants = [['brand', ['business.jobs.write']], ['dealer', ['business.records.read']]];
    expect(renderToStaticMarkup(<BusinessJobs/>)).toContain(label);
    state.grants = [['brand', ['business.jobs.write']]];
  });
  it('wraps long references and keeps the official care page as its only mount', () => {
    const css = readFileSync(new URL('../../../../web/features/brand-assessment/styles.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.bt-job dd\s*\{[^}]*min-inline-size: 0;[^}]*overflow-wrap: anywhere;/);
    const care = readFileSync(new URL('../../../../web/features/service-directory/view.tsx', import.meta.url), 'utf8');
    expect(care).toContain('<BusinessJobs/>');
  });
  it('has Arabic for every jobs string', () => {
    for (const key of Object.keys(words.en)) expect(String(words.ar[key as keyof typeof words.ar]).trim()).not.toBe('');
  });
});
