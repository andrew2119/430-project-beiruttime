import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Dependency } from './dependency';

beforeEach(() => {
  vi.useFakeTimers();
  // Use the same clock for the deadline and the simulated upstream response.
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('Deadline exceeded', 'TimeoutError')), ms);
    return controller.signal;
  });
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function delayedResponse(ms: number, status = 200) {
  const upstream = vi.fn((_url: URL, options: RequestInit) => new Promise<Response>((resolve, reject) => {
    const timer = setTimeout(() => resolve(Response.json({ accepted: true }, { status })), ms);
    options.signal!.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(options.signal!.reason);
    }, { once: true });
  }));
  vi.stubGlobal('fetch', upstream);
  return upstream;
}

it.each(['login', 'register', 'reauthenticate', 'password', 'reset', 'refresh'])('allows a 1.4 second credential operation: %s', async operation => {
  const upstream = delayedResponse(1400);
  const dependency = new Dependency('identity', 'https://identity.test');
  const pending = dependency.request('POST', `/v1/accounts/${operation}`, 'test-request', {
    headers: { 'Idempotency-Key': 'test-operation' }, body: '{}',
  });
  await vi.advanceTimersByTimeAsync(1400);
  const response = await pending;
  expect(response).toBeInstanceOf(Response);
  expect((response as Response).status).toBe(200);
  expect(await (response as Response).json()).toEqual({ accepted: true });
  expect(AbortSignal.timeout).toHaveBeenCalledWith(8000);
  expect(upstream).toHaveBeenCalledTimes(1);
  expect(new Headers(upstream.mock.calls[0][1].headers).get('Idempotency-Key')).toBe('test-operation');
  expect(dependency.active).toBe(0);
});

it.each([
  ['identity', 'GET', '/v1/businesses/test-business'],
  ['identity', 'GET', '/internal/v1/principal'],
  ['identity', 'GET', '/v1/accounts/recovery'],
  ['catalog', 'POST', '/v1/accounts/login'],
  ['identity', 'GET', '/v1/accounts/login'],
])('retains the read budget for %s %s %s', async (service, method, path) => {
  const upstream = delayedResponse(1400);
  const dependency = new Dependency(service, 'https://service.test');
  let settled = false;
  const pending = dependency.request(method, path, 'test-request').then(result => { settled = true; return result; });
  await vi.advanceTimersByTimeAsync(1199);
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(await pending).toEqual({ kind: 'unavailable', dependency: service });
  expect(AbortSignal.timeout).toHaveBeenCalledWith(1200);
  expect(upstream).toHaveBeenCalledTimes(1);
  expect(dependency.active).toBe(0);
});

it('bounds credential calls at eight seconds without retrying', async () => {
  const upstream = delayedResponse(9000);
  const dependency = new Dependency('identity', 'https://identity.test');
  let settled = false;
  const pending = dependency.request('POST', '/v1/accounts/login', 'test-request').then(result => { settled = true; return result; });
  await vi.advanceTimersByTimeAsync(7999);
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(await pending).toEqual({ kind: 'unavailable', dependency: 'identity' });
  await vi.advanceTimersByTimeAsync(10000);
  expect(upstream).toHaveBeenCalledTimes(1);
  expect(dependency.active).toBe(0);
});

it('returns a quote created after the former quote deadline', async () => {
  const upstream = delayedResponse(12000, 201);
  const dependency = new Dependency('pricing', 'https://pricing.test');
  const pending = dependency.request('POST', '/v1/quotes', 'test-request', {
    headers: { 'Idempotency-Key': 'test-quote-operation' }, body: '{}',
  });
  await vi.advanceTimersByTimeAsync(12000);
  const response = await pending;
  expect(response).toBeInstanceOf(Response);
  expect((response as Response).status).toBe(201);
  expect(await (response as Response).json()).toEqual({ accepted: true });
  expect(AbortSignal.timeout).toHaveBeenCalledExactlyOnceWith(28600);
  expect(upstream).toHaveBeenCalledTimes(1);
  expect(new Headers(upstream.mock.calls[0][1].headers).get('Idempotency-Key')).toBe('test-quote-operation');
});

it('answers a burst of sixteen simultaneous page reads from one slow origin', async () => {
  const upstream = delayedResponse(400);
  const dependency = new Dependency('catalog', 'https://catalog.test');
  const pending = Promise.all(Array.from({ length: 16 }, (_, index) => dependency.get(`/v1/listings/burst-${index}`, 'test-request')));
  await vi.advanceTimersByTimeAsync(400);
  const responses = await pending;
  expect(responses.filter(response => !(response instanceof Response))).toEqual([]);
  expect(await Promise.all(responses.map(response => (response as Response).json()))).toEqual(Array(16).fill({ accepted: true }));
  expect(upstream).toHaveBeenCalledTimes(16);
  expect(dependency.active).toBe(0);
});

it('lets a call past the running limit wait for a freed place and spends the wait from its deadline', async () => {
  const upstream = delayedResponse(300);
  const dependency = new Dependency('test-service', 'https://service.test');
  const pending = Promise.all(Array.from({ length: 17 }, (_, index) => dependency.get(`/v1/listings/queued-${index}`, 'test-request')));
  await vi.advanceTimersByTimeAsync(0);
  expect(upstream).toHaveBeenCalledTimes(16);
  await vi.advanceTimersByTimeAsync(600);
  const responses = await pending;
  expect(responses.every(response => response instanceof Response)).toBe(true);
  expect(upstream).toHaveBeenCalledTimes(17);
  expect(AbortSignal.timeout).toHaveBeenLastCalledWith(900);
  expect(dependency.active).toBe(0);
});

it('answers unavailable when the wait for a place runs out, without opening the circuit', async () => {
  const upstream = delayedResponse(1000);
  const dependency = new Dependency('test-service', 'https://service.test');
  const running = Array.from({ length: 16 }, (_, index) => dependency.get(`/v1/listings/held-${index}`, 'test-request'));
  const waiters = Array.from({ length: 3 }, (_, index) => {
    let settled = false;
    const result = dependency.get(`/v1/listings/waiting-${index}`, 'test-request').then(response => { settled = true; return response; });
    return { result, settled: () => settled };
  });
  await vi.advanceTimersByTimeAsync(599);
  expect(waiters.some(waiter => waiter.settled())).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  for (const waiter of waiters) expect(await waiter.result).toEqual({ kind: 'unavailable', dependency: 'test-service' });
  expect(dependency.circuit().failures).toBe(0);
  expect(dependency.circuit().openedAt).toBe(0);
  await vi.advanceTimersByTimeAsync(400);
  expect((await Promise.all(running)).every(response => response instanceof Response)).toBe(true);
  expect(upstream).toHaveBeenCalledTimes(16);
  expect(dependency.active).toBe(0);
});

it('refuses at once when every place and every waiting slot is taken', async () => {
  delayedResponse(500);
  const dependency = new Dependency('test-service', 'https://service.test', 1200, 2, 10000, 1);
  const admitted = [0, 1, 2].map(index => dependency.get(`/v1/listings/admitted-${index}`, 'test-request'));
  expect(await dependency.get('/v1/listings/refused', 'test-request')).toEqual({ kind: 'unavailable', dependency: 'test-service' });
  expect(dependency.circuit().failures).toBe(0);
  await vi.advanceTimersByTimeAsync(500);
  expect((await Promise.all(admitted.slice(0, 2))).every(response => response instanceof Response)).toBe(true);
  await vi.advanceTimersByTimeAsync(500);
  expect(await admitted[2]).toBeInstanceOf(Response);
  expect(AbortSignal.timeout).toHaveBeenLastCalledWith(700);
  expect(dependency.active).toBe(0);
});

it('refuses a waiting call when the circuit opens before its turn', async () => {
  const upstream = delayedResponse(100, 503);
  const dependency = new Dependency('test-service', 'https://service.test', 1200, 1);
  const results = await Promise.all([
    ...[0, 1, 2, 3].map(index => dependency.get(`/v1/records/failing-${index}`, 'test-request')),
    vi.advanceTimersByTimeAsync(300),
  ]);
  expect(results.slice(0, 4)).toEqual(Array(4).fill({ kind: 'unavailable', dependency: 'test-service' }));
  expect(upstream).toHaveBeenCalledTimes(3);
  expect(dependency.circuit().openedAt).not.toBe(0);
  expect(dependency.active).toBe(0);
});
