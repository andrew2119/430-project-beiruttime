import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Dependency } from '../../gateway/dependency';
import { readFileSync } from 'node:fs';
import { ASSIGNMENT_READS_AT_ONCE, DECISION_READS_AT_ONCE, READINESS_READS_AT_ONCE, assignmentGate, decisionGate, readGate, readinessGate } from './read-gate';

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('Deadline exceeded', 'TimeoutError')), ms);
    return controller.signal;
  });
  // The service answers each assignments call in about 2.4 s, as it did on the demo.
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => setTimeout(() => resolve(Response.json({ ok: true })), 2400))));
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const cards = 24;
const path = (index: number) => `/v1/customization-assignments/request-${index}?organization_id=brand`;
const answered = (reply: Response | { kind: string }) => reply instanceof Response && reply.status === 200;

it('without the gate, a page of 24 request cards is turned away by the gateway (the step 33 fault)', async () => {
  const gateway = new Dependency('service-operations', 'https://service-operations.test');
  const replies = Promise.all(Array.from({ length: cards }, (_, index) => gateway.request('GET', path(index), `r${index}`)));
  await vi.advanceTimersByTimeAsync(20_000);
  expect((await replies).filter(reply => !answered(reply)).length).toBeGreaterThanOrEqual(cards - 16);
});

it('with the gate, all 24 cards load and the gateway never turns one away', async () => {
  const gateway = new Dependency('service-operations', 'https://service-operations.test');
  const replies = Promise.all(Array.from({ length: cards }, (_, index) => assignmentGate(() => gateway.request('GET', path(index), `r${index}`))));
  await vi.advanceTimersByTimeAsync(60_000);
  const all = await replies;
  expect(all.every(answered)).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(cards);
});

it('runs no more than the limit at once, in arrival order, and a cancelled wait never starts', async () => {
  const gate = readGate(2);
  const started: number[] = [];
  let running = 0, peak = 0;
  const job = (index: number) => async () => { started.push(index); peak = Math.max(peak, ++running); await new Promise(resolve => setTimeout(resolve, 100)); running--; return index; };
  const cancel = new AbortController();
  const jobs = [0, 1, 2, 3].map(index => gate(job(index), index === 2 ? cancel.signal : undefined).catch(() => -1));
  cancel.abort();
  await vi.advanceTimersByTimeAsync(1000);
  expect(await Promise.all(jobs)).toEqual([0, 1, -1, 3]);
  expect(started).toEqual([0, 1, 3]);
  expect(peak).toBe(2);
});

it('keeps the limit below the gateway slots so other reads of the page still get a place', () => {
  expect(ASSIGNMENT_READS_AT_ONCE).toBeLessThanOrEqual(8);
});

it.each([['decision', decisionGate, DECISION_READS_AT_ONCE], ['decision-readiness', readinessGate, READINESS_READS_AT_ONCE]] as const)(
  'the %s read of 24 cards never has more than its limit in flight, and every card is answered', async (_name, gate, limit) => {
    let running = 0, peak = 0;
    const replies = Promise.all(Array.from({ length: cards }, () => gate(async () => {
      running++; peak = Math.max(peak, running);
      await new Promise(resolve => setTimeout(resolve, 1000));
      running--; return true;
    })));
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await replies).every(Boolean)).toBe(true);
    expect(peak).toBe(limit);
  });

it('each card asks for its decision and its readiness only through those gates', () => {
  const source = readFileSync(new URL('./read.ts', import.meta.url), 'utf8');
  expect(source).toMatch(/decisionGate\(\(\)=>authenticatedRequest<Decision>/);
  expect(source).toMatch(/readinessGate\(\(\)=>authenticatedRequest<DecisionReadiness>/);
});
