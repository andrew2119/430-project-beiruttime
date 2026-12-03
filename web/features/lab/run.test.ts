import { afterEach, describe, expect, it, vi } from 'vitest';
import { storyRun } from './run';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.doUnmock('./key'); vi.doUnmock('@/lib/api/client'); });

const ids = {
  auctionWatch: '11111111-1111-4111-8111-111111111111',
  buyNowWatch: '22222222-2222-4222-8222-222222222222',
  offerWatch: '33333333-3333-4333-8333-333333333333',
  rivalWatch: '44444444-4444-4444-8444-444444444444',
  staffBusiness: '55555555-5555-4555-8555-555555555555',
};

describe('a story run answer', () => {
  it('is a run only with a run set and every id a lowercase uuid', () => {
    expect(storyRun({ set: 'run-0a1b2c3d', ids })?.set).toBe('run-0a1b2c3d');
    expect(storyRun({ set: 'run-0a1b2c3d' })).toBeNull();
    expect(storyRun({ set: 'demo', ids })).toBeNull();
    expect(storyRun({ set: 'run-0a1b2c3d', ids: { ...ids, offerWatch: 'needs-id-offer' } })).toBeNull();
    expect(storyRun(null)).toBeNull();
  });
  it('keeps only the five ids, nothing else the server added', () => {
    const run = storyRun({ set: 'run-0a1b2c3d', ids: { ...ids, extra: ids.offerWatch } });
    expect(Object.keys(run!.ids).sort()).toEqual(Object.keys(ids).sort());
  });
});

describe('starting a story run', () => {
  const business = ids.staffBusiness;
  const watches = { auctionWatch: ids.auctionWatch, buyNowWatch: ids.buyNowWatch, offerWatch: ids.offerWatch, rivalWatch: ids.rivalWatch };

  async function started(make: (api: typeof import('@/lib/api/client').ApiError) => Array<unknown | Error>) {
    vi.resetModules();
    const calls: Array<{ path: string; options: RequestInit & { deadlineMs?: number } }> = [];
    const { ApiError } = await import('@/lib/api/client');
    const answers = make(ApiError);
    vi.doMock('./key', () => ({ readLabKey: () => 'kit-key-for-the-test' }));
    vi.doMock('@/lib/api/client', () => ({
      ApiError,
      request: async (path: string, options: RequestInit & { deadlineMs?: number }) => {
        calls.push({ path, options });
        const next = answers.shift();
        if (next instanceof Error) throw next;
        return next;
      },
    }));
    vi.stubGlobal('localStorage', (() => {
      const kept = new Map<string, string>();
      return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
    })());
    vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true });
    vi.useFakeTimers();
    const run = await import('./run');
    return { run, calls };
  }

  it('starts the run, signs in its own staff, sets up the four watches and keeps the ids', async () => {
    const { run, calls } = await started(() => [{ set: 'run-0a1b2c3d', business }, { access_token: 'staff-token' }, watches, {}]);
    const result = await run.startStoryRun();
    expect(result?.set).toBe('run-0a1b2c3d');
    expect(result?.ids).toEqual({ ...watches, staffBusiness: business });
    expect(calls.map(call => call.path)).toEqual([
      '/api/web/v1/identity/v1/demo-entry/runs',
      '/api/web/v1/identity/v1/demo-entry/sessions',
      `/api/web/v1/catalog/v1/demo-runs/run-0a1b2c3d/watches?organization_id=${business}`,
      `/api/web/v1/service-operations/v1/directory/businesses/${business}`,
    ]);
    // The run's shop lists in the care directory with the shop staff's own sign-in and a key fixed per run.
    expect(calls[3].options.method).toBe('PUT');
    expect((calls[3].options.headers as Record<string, string>)['Idempotency-Key']).toBe('run-0a1b2c3d-care-profile');
    expect((calls[3].options.headers as Record<string, string>).Authorization).toBe('Bearer staff-token');
    expect(JSON.parse(String(calls[3].options.body))).toMatchObject({ expected_revision: 0, published: true, capabilities: ['maintenance'] });
    expect(JSON.parse(String(calls[1].options.body))).toMatchObject({ set: 'run-0a1b2c3d', role: 'staff' });
    expect((calls[2].options.headers as Record<string, string>).Authorization).toBe('Bearer staff-token');
    expect(calls[2].options.deadlineMs).toBe(run.setupDeadlineMs);
    // The key travels in the bodies only, never in an address.
    expect(calls.every(call => !call.path.includes('kit-key'))).toBe(true);
    expect(run.readStoryRun()?.set).toBe('run-0a1b2c3d');
  });

  it('repeats the setup call while the demo says it is still being made, then keeps the run', async () => {
    const { run, calls } = await started(Api => [
      { set: 'run-0a1b2c3d', business }, { access_token: 't' }, new Api(409, 'try_later', ''), new Api(503, 'try_later', ''), watches, new Api(409, 'try_later', ''), {},
    ]);
    const pending = run.startStoryRun();
    await vi.advanceTimersByTimeAsync(10000);
    expect((await pending)?.ids.auctionWatch).toBe(ids.auctionWatch);
    expect(calls.filter(call => call.path.includes('/demo-runs/'))).toHaveLength(3);
    expect(calls.filter(call => call.path.includes('/directory/businesses/'))).toHaveLength(2);
  });

  it('keeps no run when the setup is refused, and says why', async () => {
    const { run } = await started(Api => [{ set: 'run-0a1b2c3d', business }, { access_token: 't' }, new Api(404, 'not_found', '')]);
    await expect(run.startStoryRun()).rejects.toMatchObject({ status: 404 });
    expect(run.readStoryRun()).toBeNull();
  });

  it('keeps no run when the demo does not answer with a set and a business', async () => {
    const { run, calls } = await started(() => [{ set: 'run-0a1b2c3d' }]);
    expect(await run.startStoryRun()).toBeNull();
    expect(calls).toHaveLength(1);
  });
});

describe('asking for the run\'s step 27 draft', () => {
  const business = ids.staffBusiness;
  const run = { set: 'run-0a1b2c3d' as const, ids };

  async function asked(make: (api: typeof import('@/lib/api/client').ApiError) => Array<unknown | Error>) {
    vi.resetModules();
    const calls: Array<{ path: string; options: RequestInit }> = [];
    const { ApiError } = await import('@/lib/api/client');
    const answers = make(ApiError);
    vi.doMock('./key', () => ({ readLabKey: () => 'kit-key-for-the-test' }));
    vi.doMock('@/lib/api/client', () => ({
      ApiError,
      request: async (path: string, options: RequestInit) => {
        calls.push({ path, options });
        const next = answers.shift();
        if (next instanceof Error) throw next;
        return next;
      },
    }));
    return { module: await import('./run'), calls };
  }

  it('signs in the run\'s own buyer on a throwaway slot and asks the demo once, with that buyer\'s token', async () => {
    const { module, calls } = await asked(() => [{ access_token: 'buyer-token' }, { created: true }, { draft_id: 'x', path: '/custom-requests?draft=x' }]);
    expect(await module.requestRunDraft(run)).toBe('made');
    expect(calls.map(call => call.path)).toEqual([
      '/api/web/v1/identity/v1/demo-entry/sessions',
      '/api/web/v1/orders/v1/demo-runs/run-0a1b2c3d/sale',
      '/api/web/v1/catalog/v1/demo-runs/run-0a1b2c3d/request-draft',
      '/api/web/v1/identity/v1/accounts/logout',
    ]);
    expect(JSON.parse(String(calls[0].options.body))).toMatchObject({ set: 'run-0a1b2c3d', role: 'buyer' });
    expect((calls[0].options.headers as Record<string, string>)['X-BT-Session-Slot']).toBeTruthy();
    expect((calls[1].options.headers as Record<string, string>).Authorization).toBe('Bearer buyer-token');
    // The run's own sale is completed with the same buyer token, before the draft.
    expect(calls[1].options.method).toBe('POST');
    expect((calls[2].options.headers as Record<string, string>).Authorization).toBe('Bearer buyer-token');
    expect(calls.every(call => !call.path.includes('kit-key') && !call.path.includes(business))).toBe(true);
  });

  it('says later when the sale is not paid yet, and still makes the draft', async () => {
    const { module, calls } = await asked(Api => [{ access_token: 't' }, new Api(409, 'sale_not_paid', ''), { draft_id: 'x' }]);
    expect(await module.requestRunDraft(run)).toBe('later');
    expect(calls.map(call => call.path)).toContain('/api/web/v1/catalog/v1/demo-runs/run-0a1b2c3d/request-draft');
  });

  it('says later when no design is saved yet', async () => {
    const { module } = await asked(Api => [{ access_token: 't' }, { created: true }, new Api(409, 'try_later', '')]);
    expect(await module.requestRunDraft(run)).toBe('later');
  });
});

describe('the step 27 ask leaves no sign-in behind (w071)', () => {
  const run = { set: 'run-0a1b2c3d' as const, ids };
  const signOut = '/api/web/v1/identity/v1/accounts/logout';

  async function asking(steps: (api: typeof import('@/lib/api/client').ApiError) => Array<unknown | Error>, locks?: unknown) {
    vi.resetModules();
    const calls: Array<{ path: string; options: RequestInit }> = [];
    const { ApiError } = await import('@/lib/api/client');
    const answers = steps(ApiError);
    vi.doMock('./key', () => ({ readLabKey: () => 'kit-key-for-the-test' }));
    vi.doMock('@/lib/api/client', () => ({
      ApiError,
      request: async (path: string, options: RequestInit) => {
        calls.push({ path, options });
        const next = path === signOut ? { signed_out: true } : answers.shift();
        if (next instanceof Error) throw next;
        return next;
      },
    }));
    vi.stubGlobal('navigator', { locks });
    return { module: await import('./run'), calls };
  }
  const slotOf = (call: { options: RequestInit }) => (call.options.headers as Record<string, string>)['X-BT-Session-Slot'];

  it('signs the throwaway slot out after a made draft, on the same slot it signed in on', async () => {
    const { module, calls } = await asking(() => [{ access_token: 'b' }, { created: true }, { draft_id: 'x' }]);
    expect(await module.requestRunDraft(run)).toBe('made');
    expect(calls.map(call => call.path).at(-1)).toBe(signOut);
    expect(slotOf(calls.at(-1)!)).toBe(slotOf(calls[0]));
  });

  it('signs it out when no design is saved yet and when the ask fails', async () => {
    const later = await asking(Api => [{ access_token: 'b' }, { created: true }, new Api(409, 'try_later', '')]);
    expect(await later.module.requestRunDraft(run)).toBe('later');
    expect(later.calls.at(-1)!.path).toBe(signOut);
    const failed = await asking(Api => [{ access_token: 'b' }, { created: true }, new Api(503, 'unavailable', '')]);
    await expect(failed.module.requestRunDraft(run)).rejects.toMatchObject({ status: 503 });
    expect(failed.calls.at(-1)!.path).toBe(signOut);
  });

  it('is still answered when the sign-out itself fails', async () => {
    vi.resetModules();
    const { ApiError } = await import('@/lib/api/client');
    vi.doMock('./key', () => ({ readLabKey: () => 'kit-key-for-the-test' }));
    vi.doMock('@/lib/api/client', () => ({
      ApiError,
      request: async (path: string) => {
        if (path === signOut) throw new ApiError(503, 'unavailable', '');
        return path.includes('sessions') ? { access_token: 'b' } : { draft_id: 'x' };
      },
    }));
    vi.stubGlobal('navigator', {});
    expect(await (await import('./run')).requestRunDraft(run)).toBe('made');
  });

  it('asks one at a time across tabs: the next sign-in waits for the earlier ask to be signed out', async () => {
    let tail: Promise<unknown> = Promise.resolve();
    const locks = { request: (_name: string, work: () => Promise<unknown>) => { const next = tail.then(work); tail = next.catch(() => {}); return next; } };
    const { module, calls } = await asking(Api => [
      { access_token: 'a' }, { created: true }, new Api(409, 'try_later', ''), { access_token: 'b' }, { created: true }, new Api(409, 'try_later', ''), { access_token: 'c' }, { created: true }, new Api(409, 'try_later', ''),
    ], locks);
    await Promise.all([module.requestRunDraft(run), module.requestRunDraft(run), module.requestRunDraft(run)]);
    const order = calls.map(call => (call.path === signOut ? 'out' : call.path.includes('sessions') ? 'in' : 'ask'));
    expect(order).toEqual(['in', 'ask', 'ask', 'out', 'in', 'ask', 'ask', 'out', 'in', 'ask', 'ask', 'out']);
  });

  it('keeps at most one throwaway sign-in alive and none after, however many tabs ask, with a design saved', async () => {
    let tail: Promise<unknown> = Promise.resolve();
    const locks = { request: (_name: string, work: () => Promise<unknown>) => { const next = tail.then(work); tail = next.catch(() => {}); return next; } };
    const { module, calls } = await asking(() => [
      { access_token: 'a' }, { created: true }, { draft_id: 'x', created: true }, { access_token: 'b' }, { created: true }, { draft_id: 'x', created: false }, { access_token: 'c' }, { created: true }, { draft_id: 'x', created: false },
    ], locks);
    const answers = await Promise.all([1, 2, 3].map(() => module.requestRunDraft(run)));
    expect(answers).toEqual(['made', 'made', 'made']);
    let alive = 0, most = 0;
    for (const call of calls) {
      if (call.path.includes('sessions')) alive += 1;
      if (call.path === signOut) alive -= 1;
      most = Math.max(most, alive);
    }
    expect(most).toBe(1);
    expect(alive).toBe(0);
    expect(calls.filter(call => call.path.includes('request-draft'))).toHaveLength(3);
  });
});
