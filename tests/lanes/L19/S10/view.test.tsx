import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ locale: 'en' as 'en' | 'ar', search: '', fingerprint: 'scope-1' as string | null,
  session: 'authenticated' as 'authenticated' | 'signed-out' | 'restoring' | 'unavailable',
  grants: [['business-1', ['business.jobs.write']]] as [string, string[]][], reads: {} as Record<string, Record<string, unknown>> }));
const { request, pressed } = vi.hoisted(() => ({ request: vi.fn<(...call: unknown[]) => Promise<unknown>>(async () => ({})),
  pressed: new Map<unknown, () => void>() }));
// Static rendering has no clicks: remember what each button would do, then draw the real one.
vi.mock('@beirut-time/ui/foundation', async original => {
  const real = await original<typeof import('../../../../packages/ui/src/foundation/index')>();
  return { ...real, Button: (props: ComponentProps<typeof real.Button>) => {
    pressed.set(props.children, props.onClick as () => void);
    return <real.Button {...props}/>;
  } };
});
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(state.search) }));
vi.mock('@/shell/locale-context', () => ({ useLocale: () => state.locale }));
vi.mock('@/shell/access-context', () => ({ useAccessContext: () => ({ fingerprint: state.fingerprint }) }));
vi.mock('@/shell/foundation/page', () => ({ PageFrame: ({ children }: { children: unknown }) => children, PageBody: ({ children }: { children: unknown }) => children,
  PageHeader: ({ title }: { title: string }) => title }));
vi.mock('@/features/identity/session', () => ({ authenticatedRequest: request,
  useSessionState: () => state.session,
  signInHref: (next: string, locale: string) => `/${locale}/account?next=${encodeURIComponent(next)}`,
  useSession: () => state.session !== 'authenticated' ? null
    : { principal: { organization_grants: state.grants.map(([organization_id, permissions]) => ({ organization_id, permissions, roles: [] })) } } }));
vi.mock('@/lib/page-speed/read', () => ({ usePageRead: (read: { key: readonly unknown[] } | null) =>
  ({ isPending: false, isError: false, isFetching: false, error: null, data: undefined, refetch: vi.fn(), ...(read ? state.reads[String(read.key[0])] ?? {} : {}) }) }));
import { ApiError } from '../../../../web/lib/api/client';
import AuthorizedWork, { WorkJobs, useWorkJobs, refusal, workStatus } from '../../../../web/features/authorized-work/view';
import { jobsRead, workRead, historyRead, subjectRead, sendCommand, operationRead, requestsRead, sendArrival, myJobsRead, myJobRead, myStepsRead } from '../../../../web/features/authorized-work/read';
import MyCareJobs, { jobSteps, nextStep } from '../../../../web/features/authorized-work/mine';
import en from '../../../../web/features/authorized-work/en.json';
import ar from '../../../../web/features/authorized-work/ar.json';
import registration from '../../../../web/registrations/L19';
import { areaForPath, permittedEntries } from '../../../../web/shell/navigation';
import type { WorkJob } from '../../../../packages/contracts-service/authorized-work/v1';

const job = (id: string, change: Partial<WorkJob> = {}): WorkJob => ({ id, watch_id: 'watch-' + id, order_kind: 'service', payment_state: 'paid_held',
  custody: true, held: false, created_at: '2026-11-20T10:00:00+00:00', ...change });
const words = { en, ar };
/** Text as it appears in markup, where an apostrophe is written as a reference. */
const shown = (text: string) => text.replaceAll("'", '&#x27;');
function Listed() {
  return <WorkJobs list={useWorkJobs('scope-1', 'business-1')} disabled={false} opened="" onOpen={() => {}}/>;
}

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
  it('sends the fresh read, the command and the lookup for the same business', async () => {
    const base = '/api/web/v1/service-operations/v1/authorized-work';
    await subjectRead('scope-1', 'business 1', 'job/1');
    expect(request).toHaveBeenLastCalledWith(`${base}/subjects/job%2F1?organization_id=business%201`, { accessFingerprint: 'scope-1' });
    await sendCommand('scope-1', 'business 1', '{"kind":"damage"}');
    expect(request).toHaveBeenLastCalledWith(`${base}/commands?organization_id=business%201`,
      { method: 'POST', accessFingerprint: 'scope-1', headers: { 'Content-Type': 'application/json' }, body: '{"kind":"damage"}' });
    await operationRead('scope-1', 'business 1', 'operation/1');
    expect(request).toHaveBeenLastCalledWith(`${base}/operations/operation%2F1?organization_id=business%201`, { accessFingerprint: 'scope-1' });
  });
});

describe('Care job reads', () => {
  it("lists a shop's requests, records an arrival, and reads a customer's own jobs and steps", async () => {
    const signal = new AbortController().signal;
    const scoped = { signal, accessFingerprint: 'scope-1' };
    const choices = '/api/web/v1/service-operations/v1/directory/maintenance/business%201/choices';
    await requestsRead('scope-1', 'business 1', null).ask(signal);
    expect(request).toHaveBeenLastCalledWith(choices, scoped);
    await requestsRead('scope-1', 'business 1', 'after 2').ask(signal);
    expect(request).toHaveBeenLastCalledWith(`${choices}?after=after%202`, scoped);
    await sendArrival('scope-1', 'business 1', 'job/1', '{"location":"Counter"}');
    expect(request).toHaveBeenLastCalledWith('/api/web/v1/orders/v1/work-authority/jobs/job%2F1/received?organization_id=business%201',
      { method: 'POST', accessFingerprint: 'scope-1', headers: { 'Content-Type': 'application/json' }, body: '{"location":"Counter"}' });
    await myJobsRead('scope-1').ask(signal);
    expect(request).toHaveBeenLastCalledWith('/api/web/v1/orders/v1/orders', scoped);
    await myJobRead('scope-1', 'order/1').ask(signal);
    expect(request).toHaveBeenLastCalledWith('/api/web/v1/orders/v1/orders/order%2F1', scoped);
    await myStepsRead('scope-1', 'order/1').ask(signal);
    expect(request).toHaveBeenLastCalledWith('/api/web/v1/service-operations/v1/authorized-work/mine/order%2F1', scoped);
  });
});

describe('Authorized work answers', () => {
  it.each(['expired', 'unpaid', 'custody_not_current', 'commitment_not_current', 'stale', 'denied'])('shows its own words for the %s refusal', code => {
    expect(refusal(new ApiError(code === 'denied' ? 403 : 409, code, '', { not_applied: true }))).toBe(code);
    for (const locale of ['en', 'ar'] as const) {
      expect(words[locale][code as keyof typeof en], `${locale} ${code}`).toEqual(expect.stringMatching(/\S/));
    }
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
  it.each(['en', 'ar'] as const)('lists each accepted job with its kind, status, date and an open button in %s', locale => {
    state.locale = locale;
    state.reads = { 'authorized-work-jobs.v1': { data: { items: [job('job-1'), job('job-2', { held: true })], next_cursor: 'after-2' } } };
    const html = renderToStaticMarkup(<Listed/>);
    const t = words[locale];
    for (const text of [t.jobs, t.serviceJob, t.work_authorized, t.work_held, t.moreJobs, t.refresh]) expect(html).toContain(shown(text));
    expect(html).not.toContain('job-1');
    expect(html).toContain('<time dateTime="2026-11-20T10:00:00+00:00">');
    expect(html.match(new RegExp(`>${t.openWork}<`, 'g'))).toHaveLength(2);
    expect(html).not.toContain(t.previousJobs);
  });
  it.each(['en', 'ar'] as const)('says plainly when there are no accepted jobs in %s', locale => {
    state.locale = locale; state.reads = { 'authorized-work-jobs.v1': { data: { items: [], next_cursor: null } } };
    const html = renderToStaticMarkup(<Listed/>);
    expect(html).toContain(words[locale].jobsEmptyBody);
    expect(html).not.toContain(words[locale].moreJobs);
  });
  it.each([401, 403])('hides every job behind a %s answer', status => {
    state.locale = 'en'; state.reads = { 'authorized-work-jobs.v1': { isError: true, error: new ApiError(status, 'denied', ''), data: { items: [job('job-1')], next_cursor: null } } };
    const html = renderToStaticMarkup(<Listed/>);
    expect(html).toContain(en.denied);
    expect(html).not.toContain('job-1');
  });
  it('offers a retry when Orders cannot confirm the list', () => {
    state.locale = 'en'; state.reads = { 'authorized-work-jobs.v1': { isError: true, error: new ApiError(503, 'unavailable', '') } };
    const html = renderToStaticMarkup(<Listed/>);
    expect(html).toContain(en.jobsUnavailable);
    expect(html).toContain(en.retry);
  });
});

describe('Authorized work page', () => {
  it('stays closed for a member with no job or records grant', () => {
    state.locale = 'en'; state.grants = [['business-1', ['catalog.read']]]; state.reads = {};
    const html = renderToStaticMarkup(<AuthorizedWork/>);
    expect(html).toContain(en.noBusiness);
    expect(html).not.toContain(`>${en.jobs}<`);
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
  it('asks for the jobs list again after sending a command, so an unconfirmed hold shows on its job', async () => {
    // Regression: the card kept saying the job was ready after its hold was stored.
    state.locale = 'en'; state.search = 'organization_id=business-1&job=job-7';
    const reload = vi.fn(() => {
      state.reads['authorized-work-jobs.v1'] = { data: { items: [job('job-7', { held: true })], next_cursor: null }, refetch: reload };
    });
    const context = { subject_id: 'job-7', watch_id: 'watch-7', actor_id: 'staff-1', organization_id: 'business-1', expected_revision: 0,
      source_revision: 1, quote_id: 'quote-1', quote_revision: 1, policy_revision: 1, responsible_actor_id: 'staff-1',
      server_now: '2026-11-20T10:00:00+00:00', accepted_lines: [] };
    state.reads = { 'authorized-work-jobs.v1': { data: { items: [job('job-7')], next_cursor: null }, refetch: reload },
      'authorized-work.v1': { data: context } };
    request.mockImplementation(async (...call: unknown[]) =>
      String(call[0]).includes('/commands?') ? { operation_id: 'operation-1', state: 'pending' } : context);
    expect(renderToStaticMarkup(<AuthorizedWork/>)).not.toContain(shown(en.work_held));
    expect(reload).not.toHaveBeenCalled();
    pressed.get(en.save)?.();
    await vi.waitFor(() => expect(reload).toHaveBeenCalled());
    expect(renderToStaticMarkup(<AuthorizedWork/>)).toContain(shown(en.work_held));
    expect(request.mock.calls.some(call => String(call[0]).includes('/commands?'))).toBe(true);
    request.mockImplementation(async () => ({}));
    state.search = '';
  });
  it('offers the arrival record and the customer requests only to a member who works on jobs', () => {
    state.locale = 'en';
    state.reads = { 'authorized-work-jobs.v1': { data: { items: [job('job-9', { custody: false })], next_cursor: null } },
      'authorized-work-requests.v1': { data: { items: [{ id: 'choice-1', purpose: 'customization', chosen_at: '2026-11-20T10:00:00+00:00' }], next_after: null } } };
    const worker = renderToStaticMarkup(<AuthorizedWork/>);
    for (const text of [en.receive, en.requestPersonal, en.requestPersonalNext]) expect(worker).toContain(shown(text));
    expect(worker).not.toContain(`>${en.openWork}<`);
    expect(worker).not.toContain('choice-1');
    state.grants = [['business-1', ['business.records.read']]];
    const reader = renderToStaticMarkup(<AuthorizedWork/>);
    expect(reader).not.toContain(en.receive);
    expect(reader).not.toContain(en.requestPersonal);
    expect(reader).toContain(`>${en.openWork}<`);
    state.grants = [['business-1', ['business.jobs.write']]];
  });
  it('lets a records-only member read an open job without offering to record on it', () => {
    state.locale = 'en'; state.search = 'organization_id=business-1&job=job-7';
    state.grants = [['business-1', ['business.records.read']]];
    state.reads = { 'authorized-work-jobs.v1': { data: { items: [job('job-7')], next_cursor: null } },
      'authorized-work.v1': { data: { responsible_actor_id: 'staff-1', accepted_lines: [] } },
      'authorized-work-history.v1': { data: { total: 1, next_offset: null, items: [{ operation_id: 'operation-1', kind: 'damage',
        note: 'Crown found loose', next_action: 'Tell the customer', created_at: '2026-11-20T10:00:00+00:00', next_review_at: '2026-11-20T11:00:00+00:00' }] } } };
    pressed.clear();
    const html = renderToStaticMarkup(<AuthorizedWork/>);
    for (const text of ['Crown found loose', en.history, en.readOnly]) expect(html).toContain(shown(text));
    for (const absent of ['id="work-note"', 'id="work-next"', `>${en.save}<`]) expect(html).not.toContain(absent);
    expect(pressed.has(en.save)).toBe(false);
    state.search = ''; state.grants = [['business-1', ['business.jobs.write']]];
  });
  it('asks the shop for a diagnosis first, then offers to send the price it was saved for', () => {
    state.locale = 'en';
    const requests = { data: { items: [{ id: 'choice-2', purpose: 'servicing', chosen_at: '2026-11-20T10:00:00+00:00' }], next_after: null } };
    const saved = { case_id: 'choice-2', case_revision: 4, assessment_id: 'assessment-2', revision: 3, diagnosis: 'The seals are worn.',
      lines: [{ id: 'line-1', label: 'New seals', kind: 'part', mandatory: true }], current: true };
    const page = (items: unknown[]) => {
      state.reads = { 'authorized-work-jobs.v1': { data: { items: [], next_cursor: null } },
        'authorized-work-requests.v1': requests, 'authorized-work-diagnoses.v1': { data: { items } } };
      return renderToStaticMarkup(<AuthorizedWork/>);
    };
    const waiting = page([]);
    expect(waiting).toContain(shown(en.requestNext));
    expect(waiting).toContain(en.writeDiagnosis);
    expect(waiting).not.toContain(en.sendPrice);
    const ready = page([saved]);
    expect(ready).toContain('The seals are worn.');
    expect(ready).toContain('href="/en/repair-quotes?source_id=choice-2&amp;source_revision=4&amp;assessment_id=assessment-2&amp;assessment_revision=3&amp;organization_id=business-1"');
    const outdated = page([{ ...saved, current: false }]);
    expect(outdated).toContain(shown(en.diagnosisOutdated));
    expect(outdated).not.toContain(en.sendPrice);
  });
  it.each(['en', 'ar'] as const)('shows a visitor one sentence and a sign-in that returns to the page in %s', locale => {
    state.locale = locale; state.session = 'signed-out'; state.reads = {};
    const shop = renderToStaticMarkup(<AuthorizedWork/>);
    expect(shop).toContain(shown(words[locale].guestBody));
    expect(shop).toContain(`href="/${locale}/account?next=%2Fbusiness%2Fwork"`);
    expect(shop).not.toContain(shown(words[locale].notice));
    const customer = renderToStaticMarkup(<MyCareJobs/>);
    expect(customer).toContain(shown(words[locale].mineGuest));
    expect(customer).toContain(`href="/${locale}/account?next=%2Fcare%2Fjobs"`);
    state.session = 'authenticated';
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

describe('My care jobs', () => {
  const when = (hour: number) => `2026-11-20T${hour}:00:00+00:00`;
  const order = { id: 'order-1', order_kind: 'service_job', state: 'paid_held', total_minor: 18000 };
  it.each(['en', 'ar'] as const)('shows each care job with what happens next and every step in %s', locale => {
    state.locale = locale;
    state.reads = { 'authorized-work-mine.v1': { data: { items: [order, { ...order, id: 'order-2', order_kind: 'fixed' }] } },
      'authorized-work-mine-order.v1': { data: { order, history: [{ action: 'allocate', occurred_at: when(10) },
        { action: 'reserve', occurred_at: when(10) }, { action: 'pre-release-intake', occurred_at: when(11) }] } },
      'authorized-work-mine-steps.v1': { data: { subject_id: 'order-1', paused: false, items: [{ kind: 'progress', noted_at: when(12) }] } } };
    const html = renderToStaticMarkup(<MyCareJobs/>);
    const t = words[locale];
    for (const text of [t.serviceJob, t.nextWork, t.stepAgreed, t.stepReceived, t.shopProgress]) expect(html).toContain(shown(text));
    expect(html.match(new RegExp(t.price, 'g'))).toHaveLength(1);
    expect(html).not.toContain('order-1');
  });
  it('points to the shops when there is no care job', () => {
    state.locale = 'en'; state.reads = { 'authorized-work-mine.v1': { data: { items: [] } } };
    const html = renderToStaticMarkup(<MyCareJobs/>);
    expect(html).toContain(en.mineEmpty);
    expect(html).toContain('href="/en/services"');
    expect(html).toContain('href="/en/repair-quotes"');
  });
  it('merges both records oldest first and leaves out what is not for the customer', () => {
    expect(jobSteps([{ action: 'pre-release-intake', occurred_at: when(11) }, { action: 'allocate', occurred_at: when(10) },
      { action: 'expiry-fence', occurred_at: when(12) }], [{ kind: 'progress', noted_at: when(13) }, { kind: 'unlisted', noted_at: when(14) }])
      .map(step => step.word)).toEqual(['stepAgreed', 'stepReceived', 'shopProgress']);
  });
  it('says what the job waits for and who acts next', () => {
    expect(nextStep('awaiting_notification', false, false)).toBe('nextNotice');
    expect(nextStep('awaiting_payment', false, false)).toBe('nextPay');
    expect(nextStep('payment_unknown', false, false)).toBe('nextChecking');
    expect(nextStep('paid_held', false, false)).toBe('nextBring');
    expect(nextStep('paid_held', false, true)).toBe('nextWork');
    expect(nextStep('paid_held', false, null)).toBeNull();
    expect(nextStep('paid_held', true, true)).toBe('nextPaused');
    expect(nextStep('expired_released', true, true)).toBe('nextExpired');
  });
});

describe('Authorized work registration', () => {
  it('mounts its pages, their menu entries and each gateway route for its own readers', () => {
    for (const [path, area] of [['/business/work', 'seller'], ['/business/quality', 'seller'], ['/care/jobs', 'account'], ['/care/progress', 'account']]) {
      expect(areaForPath(`/en${path}`, [...registration.routes])).toBe(area);
    }
    const menu = (role: 'brand' | 'dealer' | 'buyer') => permittedEntries([...registration.navigation], [role]).map(entry => entry.href);
    expect(menu('brand')).toEqual(['/business/work', '/business/quality']);
    expect(menu('dealer')).toEqual(['/business/work', '/business/quality']);
    expect(menu('buyer')).toEqual(['/care/jobs']);
    expect(registration.gateway.filter(entry => entry.service !== 'trust').map(entry => `${entry.methods.join()} ${entry.path}`).sort()).toEqual([
      'GET /v1/authorized-work/jobs', 'GET /v1/authorized-work/mine/:id', 'GET /v1/authorized-work/operations/:operation',
      'GET /v1/authorized-work/subjects/:id', 'GET /v1/authorized-work/subjects/:id/observations',
      'GET /v1/authorized-work/subjects/:id/quality', 'GET /v1/service-cases', 'POST /v1/authorized-work/commands',
      'POST /v1/authorized-work/subjects/:id/quality', 'POST /v1/work-authority/jobs/:id/received',
      'POST /v1/work-authority/jobs/from-quote', 'PUT /v1/service-cases/:id/diagnosis']);
    expect(registration.gateway.filter(entry => entry.service === 'orders').map(entry => entry.path)).toEqual(['/v1/work-authority/jobs/:id/received',
      '/v1/work-authority/jobs/from-quote']);
    expect(registration.gateway.filter(entry => (entry.roles as string[] | undefined)?.includes('buyer')).map(entry => entry.path)).toEqual(['/v1/authorized-work/mine/:id',
      '/v1/work-authority/jobs/from-quote']);
  });
  it('draws the shop page in Arabic with no English sentence or raw name left on it', () => {
    state.locale = 'ar'; state.search = ''; state.reads = { 'authorized-work-jobs.v1': { data: { items: [job('job-1')], next_cursor: null } } };
    const html = renderToStaticMarkup(<AuthorizedWork/>);
    for (const text of [ar.choose, ar.empty, ar.openWork]) expect(html).toContain(shown(text));
    for (const text of [en.choose, en.empty, en.openWork]) expect(html).not.toContain(shown(text));
    expect(html.replace(/<[^>]*>/g, ' ')).not.toMatch(/work_[a-z_]+|\bundefined\b/);
    state.locale = 'en';
  });
});
