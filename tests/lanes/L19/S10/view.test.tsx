import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ locale: 'en' as 'en' | 'ar', search: '', fingerprint: 'scope-1' as string | null,
  grants: [['business-1', ['business.jobs.write']]] as [string, string[]][], reads: {} as Record<string, Record<string, unknown>> }));
const { request } = vi.hoisted(() => ({ request: vi.fn(async () => ({})) }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(state.search) }));
vi.mock('@/shell/locale-context', () => ({ useLocale: () => state.locale }));
vi.mock('@/shell/access-context', () => ({ useAccessContext: () => ({ fingerprint: state.fingerprint }) }));
vi.mock('@/shell/foundation/page', () => ({ PageFrame: ({ children }: { children: unknown }) => children, PageBody: ({ children }: { children: unknown }) => children,
  PageHeader: ({ title }: { title: string }) => title }));
vi.mock('@/features/identity/session', () => ({ authenticatedRequest: request,
  useSession: () => ({ principal: { organization_grants: state.grants.map(([organization_id, permissions]) => ({ organization_id, permissions, roles: [] })) } }) }));
vi.mock('@/lib/page-speed/read', () => ({ usePageRead: (read: { key: readonly unknown[] } | null) =>
  ({ isPending: false, isError: false, isFetching: false, error: null, data: undefined, refetch: vi.fn(), ...(read ? state.reads[String(read.key[0])] ?? {} : {}) }) }));
import { ApiError } from '../../../../web/lib/api/client';
import AuthorizedWork, { WorkJobs, refusal, workStatus } from '../../../../web/features/authorized-work/view';
import { jobsRead, workRead, historyRead } from '../../../../web/features/authorized-work/read';
import en from '../../../../web/features/authorized-work/en.json';
import ar from '../../../../web/features/authorized-work/ar.json';
import registration from '../../../../web/registrations/L19';
import type { WorkJob } from '../../../../packages/contracts-service/authorized-work/v1';

const job = (id: string, change: Partial<WorkJob> = {}): WorkJob => ({ id, watch_id: 'watch-' + id, order_kind: 'service', payment_state: 'paid_held',
  custody: true, held: false, created_at: '2026-11-20T10:00:00+00:00', ...change });
const words = { en, ar };

describe('Authorized work reads', () => {
  it('names the one business on every read and binds it into each key', async () => {
    const signal = new AbortController().signal;
    const list = jobsRead('scope-1', 'business 1', 'after 2');
    expect(list.key).toEqual(['authorized-work-jobs.v1', 'scope-1', 'business 1', 'after 2']);
    await list.ask(signal);
    expect(request).toHaveBeenLastCalledWith('/api/web/v1/service-operations/v1/authorized-work/jobs?organization_id=business%201&cursor=after%202', { signal, accessFingerprint: 'scope-1' });
    await jobsRead('scope-1', 'business-1', null).ask(signal);
    expect(request).toHaveBeenLastCalledWith('/api/web/v1/service-operations/v1/authorized-work/jobs?organization_id=business-1', { signal, accessFingerprint: 'scope-1' });
    const work = workRead('scope-1', 'business-1', 'job-1');
    expect(work.key).toEqual(['authorized-work.v1', 'scope-1', 'business-1', 'job-1']);
    await work.ask(signal);
    expect(request).toHaveBeenLastCalledWith('/api/web/v1/service-operations/v1/authorized-work/subjects/job-1?organization_id=business-1', { signal, accessFingerprint: 'scope-1' });
    const history = historyRead('scope-1', 'business-1', 'job-1', 50);
    expect(history.key).toEqual(['authorized-work-history.v1', 'scope-1', 'business-1', 'job-1', 50]);
    await history.ask(signal);
    expect(request).toHaveBeenLastCalledWith('/api/web/v1/service-operations/v1/authorized-work/subjects/job-1/observations?organization_id=business-1&offset=50', { signal, accessFingerprint: 'scope-1' });
  });
  it('sends every command and lookup for the same business, never the old internal path', () => {
    const source = readFileSync(new URL('../../../../web/features/authorized-work/view.tsx', import.meta.url), 'utf8');
    expect(source).toContain('`${workPath}/commands?${scoped(organization)}`');
    expect(source).toContain('`${workPath}/operations/${encodeURIComponent(operation)}?${scoped(organization)}`');
    expect(source).toContain('`${workPath}/subjects/${encodeURIComponent(selected)}?${scoped(organization)}`');
    expect(source).not.toContain('/internal/');
  });
});

describe('Authorized work answers', () => {
  it.each(['expired', 'unpaid', 'custody_not_current', 'commitment_not_current', 'stale', 'denied'])('shows its own words for the %s refusal', code => {
    expect(refusal(new ApiError(code === 'denied' ? 403 : 409, code, '', { not_applied: true }))).toBe(code);
    for (const locale of ['en', 'ar'] as const) expect(String(words[locale][code as keyof typeof en]).trim()).not.toBe('');
  });
  it('tells a paused job apart from a recorded hold and keeps outages retryable', () => {
    expect(refusal(new ApiError(409, 'paused', '', { not_applied: true }))).toBe('workPaused');
    expect(en.workPaused).not.toBe(en.paused);
    expect(refusal(new ApiError(401, 'unauthorized', ''))).toBe('denied');
    expect(refusal(new ApiError(503, 'unavailable', ''))).toBeNull();
    expect(refusal(new ApiError(422, 'unaccepted_line', '', { not_applied: true }))).toBeNull();
    expect(refusal(new Error('network'))).toBeNull();
  });
  it('orders each job status the way the service checks it', () => {
    expect(workStatus(job('a', { held: true, custody: false, payment_state: 'unpaid' }))).toBe('work_held');
    expect(workStatus(job('a', { custody: false, payment_state: 'unpaid' }))).toBe('work_awaiting_custody');
    expect(workStatus(job('a', { payment_state: 'pending' }))).toBe('work_awaiting_payment');
    expect(workStatus(job('a', { payment_state: 'unpaid' }))).toBe('work_awaiting_payment');
    expect(workStatus(job('a'))).toBe('work_authorized');
  });
});

describe('Accepted jobs list', () => {
  it.each(['en', 'ar'] as const)('lists each accepted job with its status, reference, date and an open button in %s', locale => {
    state.locale = locale;
    state.reads = { 'authorized-work-jobs.v1': { data: { items: [job('job-1'), job('job-2', { held: true })], next_cursor: 'after-2' } } };
    const html = renderToStaticMarkup(<WorkJobs fingerprint="scope-1" organization="business-1" disabled={false} opened="" onOpen={() => {}}/>);
    const t = words[locale];
    for (const text of [t.jobs, t.work_authorized, t.work_held, t.moreJobs, t.refresh]) expect(html).toContain(text);
    expect(html).toContain('<bdi>job-1</bdi>');
    expect(html).toContain('<time dateTime="2026-11-20T10:00:00+00:00">');
    expect(html.match(new RegExp(`>${t.openWork}<`, 'g'))).toHaveLength(2);
    expect(html).not.toContain(t.previousJobs);
  });
  it.each(['en', 'ar'] as const)('says plainly when there are no accepted jobs in %s', locale => {
    state.locale = locale; state.reads = { 'authorized-work-jobs.v1': { data: { items: [], next_cursor: null } } };
    const html = renderToStaticMarkup(<WorkJobs fingerprint="scope-1" organization="business-1" disabled={false} opened="" onOpen={() => {}}/>);
    expect(html).toContain(words[locale].jobsEmptyBody);
    expect(html).not.toContain(words[locale].moreJobs);
  });
  it.each([401, 403])('hides every job behind a %s answer', status => {
    state.locale = 'en'; state.reads = { 'authorized-work-jobs.v1': { isError: true, error: new ApiError(status, 'denied', ''), data: { items: [job('job-1')], next_cursor: null } } };
    const html = renderToStaticMarkup(<WorkJobs fingerprint="scope-1" organization="business-1" disabled={false} opened="" onOpen={() => {}}/>);
    expect(html).toContain(en.denied);
    expect(html).not.toContain('job-1');
  });
  it('offers a retry when Orders cannot confirm the list', () => {
    state.locale = 'en'; state.reads = { 'authorized-work-jobs.v1': { isError: true, error: new ApiError(503, 'unavailable', '') } };
    const html = renderToStaticMarkup(<WorkJobs fingerprint="scope-1" organization="business-1" disabled={false} opened="" onOpen={() => {}}/>);
    expect(html).toContain(en.jobsUnavailable);
    expect(html).toContain(en.retry);
  });
});

describe('Authorized work page', () => {
  it('stays closed for a member with no job or records grant', () => {
    state.locale = 'en'; state.grants = [['business-1', ['catalog.read']]]; state.reads = {};
    const html = renderToStaticMarkup(<AuthorizedWork/>);
    expect(html).toContain(en.denied);
    expect(html).not.toContain(en.jobs);
    state.grants = [['business-1', ['business.jobs.write']]];
  });
  it('asks which business only when there are several', () => {
    state.locale = 'ar'; state.reads = { 'authorized-work-jobs.v1': { data: { items: [], next_cursor: null } } };
    expect(renderToStaticMarkup(<AuthorizedWork/>)).not.toContain(`>${ar.business}<`);
    state.grants = [['business-1', ['business.jobs.write']], ['business-2', ['business.records.read']]];
    expect(renderToStaticMarkup(<AuthorizedWork/>)).toContain(`>${ar.business}<`);
    state.grants = [['business-1', ['business.jobs.write']]];
  });
  it('opens the job a link names only inside the business the link names', () => {
    state.locale = 'en';
    state.reads = { 'authorized-work-jobs.v1': { data: { items: [], next_cursor: null } },
      'authorized-work.v1': { isError: true, error: new ApiError(409, 'expired', '') } };
    state.search = 'organization_id=business-1&job=job-7';
    expect(renderToStaticMarkup(<AuthorizedWork/>)).toContain(en.expired);
    state.search = 'organization_id=business-9&job=job-7';
    const other = renderToStaticMarkup(<AuthorizedWork/>);
    expect(other).not.toContain(en.expired);
    expect(other).toContain(en.empty);
    state.search = '';
  });
  it('keeps a job that lost access out of view', () => {
    state.locale = 'en'; state.search = 'organization_id=business-1&job=job-7';
    state.reads = { 'authorized-work-jobs.v1': { data: { items: [job('job-7')], next_cursor: null } },
      'authorized-work.v1': { isError: true, error: new ApiError(403, 'denied', '') } };
    const html = renderToStaticMarkup(<AuthorizedWork/>);
    expect(html).toContain(en.denied);
    expect(html).not.toContain(en.save);
    state.search = '';
  });
});

describe('Authorized work registration', () => {
  it('mounts the page, its menu entry and its five gateway routes for businesses', () => {
    expect(registration.routes).toEqual([{ path: '/business/work', roles: ['brand', 'dealer'], area: 'seller' }]);
    expect(registration.navigation?.map(entry => entry.href)).toEqual(['/business/work']);
    expect(registration.gateway.map(entry => `${entry.methods.join()} ${entry.path}`).sort()).toEqual([
      'GET /v1/authorized-work/jobs', 'GET /v1/authorized-work/operations/:operation', 'GET /v1/authorized-work/subjects/:id',
      'GET /v1/authorized-work/subjects/:id/observations', 'POST /v1/authorized-work/commands']);
    expect(registration.gateway.every(entry => entry.service === 'service-operations')).toBe(true);
  });
  it('has Arabic for every string and no leftover placeholder', () => {
    expect(Object.keys(ar).sort()).toEqual(Object.keys(en).sort());
    for (const [key, value] of Object.entries(ar)) if (typeof value === 'string') expect(value.trim(), key).not.toBe('');
    expect(Object.keys(registration.dictionaries.en).sort()).toEqual(Object.keys(registration.dictionaries.ar).sort());
    expect(en).not.toHaveProperty('composition');
  });
});
