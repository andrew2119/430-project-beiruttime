import { afterEach, expect, it, vi } from 'vitest';
import { gatewayRegistrations } from '@/registry-loader';
import { Dependency } from './dependency';
import { routeBudget, routeBudgets } from './route-budgets';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function delayedResponse(delay: number, response: Response) {
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  });
  const upstream = vi.fn((_url: URL, { signal }: RequestInit) => new Promise<Response>((resolve, reject) => {
    const timer = setTimeout(() => resolve(response), delay);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(signal.reason);
    }, { once: true });
  }));
  vi.stubGlobal('fetch', upstream);
  return upstream;
}

// The existing credential and publication cases have independent coverage.
const addedRoutes = routeBudgets.flatMap(([service, method, path, budget]) =>
  typeof path === 'string' ? [{ service, method, path, budget }] : [],
);

it.each([
  ['GET', '/v1/listings/test-record/report-subject', 11200],
  ['GET', '/v1/listings/test-record/photo-credits', undefined],
  ['GET', '/v1/listings/test-record', 4900],
  ['GET', '/v1/discovery/watches', 2150],
  ['GET', '/v1/discovery/watches/test-record', 5250],
  ['GET', '/v1/discovery/watches/test-record/auction', 5250],
  ['GET', '/v1/discovery/sellers/dealer/test-record/listings', 2150],
  ['POST', '/v1/request-drafts', 34600],
  ['GET', '/v1/request-drafts', 19400],
  ['PATCH', '/v1/request-drafts/test-record', 37600],
  ['POST', '/v1/request-drafts/test-record/submit', 88200],
  ['PUT', '/v1/brands/test-brand/compatibility/test-rule', 38200],
  ['GET', '/v1/brands/test-brand/compatibility', 8700],
  ['POST', '/v1/configurations/test-record/validate', 64200],
  ['GET', '/v1/seller/listings/test-record/media', 9700],
  ['GET', '/v1/seller/listings', 17700],
  ['POST', '/v1/seller/listings', 32200],
  ['GET', '/v1/seller/listings/test-record', 8700],
  ['PUT', '/v1/seller/listings/test-record', 29700],
  ['POST', '/v1/seller/listings/test-record/media', 49700],
  ['POST', '/v1/brand-options/configurations/test-record/references', 37700],
  ['PUT', '/v1/seller/listings/test-record/gallery', 32700],
  ['DELETE', '/v1/seller/listings/test-record/media/test-asset', 35700],
  ['GET', '/v1/seller/listings/test-record/revisions', 14700],
  ['POST', '/v1/seller/listings/test-record/pause', 87200],
  ['POST', '/v1/seller/listings/test-record/resume', 87200],
  ['POST', '/v1/seller/listings/test-record/relist', 84700],
  ['POST', '/v1/seller/listings/test-record/revisions', 190200],
  ['POST', '/v1/seller/listing-edit-operations/test-record/resume', 148200],
  ['GET', '/v1/seller/listing-edit-operations/test-record', 11700],
  ['GET', '/v1/brand-options/configurations/test-record/references/test-reference', 5700],
  ['GET', '/v1/brand-options/brands', 3900],
  ['GET', '/v1/brand-options/brands/test-brand', 9200],
  ['GET', '/v1/brand-options/configurations', 7700],
  ['GET', '/v1/brand-options/configurations/test-record', 22700],
  ['PUT', '/v1/brand-options/brands/test-brand/dial/test-option', 37700],
  ['PUT', '/v1/brand-options/configurations/test-record/dial', 55700],
  ['PUT', '/v1/options/movement/test-record', 28200],
  ['POST', '/v1/options/movement/selections', 34200],
  ['GET', '/v1/options/movement', 9700],
  ['GET', '/v1/options/movement/test-record', 6700],
  ['GET', '/v1/options/movement/selections/current', 6700],
] as const)('assigns Catalog %s %s the expected override (%s)', (method, path, budget) => {
  expect(routeBudget('catalog', method, path)).toBe(budget);
});

it('budgets private-seller evidence submission and live application reads', () => {
  expect(routeBudget('identity', 'POST', '/v1/private-seller/applications')).toBe(39200);
  expect(routeBudget('identity', 'GET', '/v1/private-seller/applications/me')).toBe(18200);
});

it.each([
  ['/v1/businesses/manage/records', '/v2/businesses/manage/records'],
  ['/v1/businesses/test-record/memberships', '/v2/businesses/test-record/memberships'],
  ['/v1/private-reviews', '/v2/private-reviews'],
  ['/v1/private-reviews/mine', '/v2/private-reviews/mine'],
  ['/v1/private-reviews/test-record', '/v2/private-reviews/test-record'],
  ['/v1/businesses', '/v2/businesses'],
])('gives the v2 twin of %s the same route budget', (v1, v2) => {
  expect(routeBudget('identity', 'GET', v2)).toBe(routeBudget('identity', 'GET', v1));
});

it.each([
  ['POST', '/v1/businesses', 59200],
  ['PATCH', '/v1/businesses/test-record', 298800],
  ['GET', '/v1/businesses/test-record', undefined],
  ['POST', '/v1/memberships', 86200],
  ['PATCH', '/v1/memberships/test-record', 89200],
  ['GET', '/v1/businesses/test-record/memberships', 29200],
  ['POST', '/v1/accounts/recovery', 44200],
  ['POST', '/v1/accounts/logout', 21200],
  ['POST', '/v1/demo-entry/sessions', 102200],
  ['GET', '/v1/demo-entry/sessions', undefined],
  ['GET', '/v1/accounts/logout', undefined],
  ['GET', '/v1/accounts/recovery', undefined],
  ['POST', '/v1/contacts/challenges', 59200],
  ['POST', '/v1/contacts/challenges/test-record/verify', 62200],
  ['GET', '/v1/two-factor', 9200],
  ['POST', '/v1/two-factor', 9200],
  ['GET', '/v1/data-requests', 18200],
  ['POST', '/v1/data-requests/deletion', 49200],
  ['POST', '/v1/data-requests/export', 70200],
  ['POST', '/v1/private-reviews', 80200],
  ['POST', '/v1/private-reviews/test-record/verdict', 86200],
  ['POST', '/v1/private-reviews/test-record/reassign', 71200],
  ['GET', '/v1/private-reviews', 23200],
  ['GET', '/v1/private-reviews/mine', 23200],
  ['GET', '/v1/private-reviews/test-record', 53200],
  ['GET', '/v1/private-reviews/test-record/evidence', 44200],
  ['POST', '/v1/listing-reviews/test-record/challenges', 57200],
  ['POST', '/v1/listing-reviews/test-record/assignment', 78200],
  ['POST', '/v1/listing-reviews/test-record/decision', 75200],
  ['POST', '/v1/listing-reviews/test-record/stock-decision', 60200],
  ['GET', '/v1/listing-reviews/test-record', 18200],
] as const)('assigns Identity %s %s the expected override (%s)', (method, path, budget) => {
  expect(routeBudget('identity', method, path)).toBe(budget);
});

it.each([
  ['catalog', '/v1/seller/listings', 6201, 32200, 201],
  ['catalog', '/v1/seller/listings/test-record/revisions', 31201, 190200, 200],
  ['catalog', '/v1/seller/listing-edit-operations/test-operation/resume', 26201, 148200, 200],
  ['service-operations', '/v1/intake/records/test-record/evidence', 6001, 47000, 201],
] as const)('returns %s %s receipts after %s ms within the %s ms deadline', async (
  service, path, delay, budget, status,
) => {
  const receipt = { operation_id: 'test-operation', revision: 2 };
  const upstream = delayedResponse(delay, Response.json(receipt, { status }));
  const client = new Dependency(service, 'https://service.test');
  const pending = client.request('POST', path, 'test-request', {
    headers: { 'Idempotency-Key': receipt.operation_id },
  });
  expect(AbortSignal.timeout).toHaveBeenCalledExactlyOnceWith(budget);
  await vi.advanceTimersByTimeAsync(delay);
  const response = await pending;
  expect(response).toBeInstanceOf(Response);
  expect((response as Response).status).toBe(status);
  expect(await (response as Response).json()).toEqual(receipt);
  expect(upstream).toHaveBeenCalledTimes(1);
  expect(new Headers(upstream.mock.calls[0][1].headers).get('Idempotency-Key')).toBe(receipt.operation_id);
});

it.each([
  ['POST', '/v1/quotes', 28600],
  ['POST', '/v1/quotes/test-record/review', 37600],
  ['GET', '/v1/quotes', 7400],
  ['GET', '/v1/quotes/test-record', 7400],
  ['GET', '/v1/offers', 7400],
  ['GET', '/v1/offers/test-record', 7400],
  ['POST', '/v1/offers', 68800],
  ['POST', '/v1/offers/test-record/block', 28400],
  ['POST', '/v1/offers/test-record/unblock', 28400],
  ['POST', '/v1/offers/test-record/counter', 61600],
  ['POST', '/v1/offers/test-record/counter/decline', 60400],
  ['POST', '/v1/offers/test-record/counter/accept', 298800],
  ['GET', '/v1/offers/minimum/test-record', 8600],
  ['PUT', '/v1/offers/minimum/test-record', 26600],
  ['POST', '/v1/offers/test-record/answer', 298800],
  ['POST', '/v1/offers/test-record/reconcile', 298800],
  ['GET', '/v1/pricing-operations/test-key', 10400],
  ['GET', '/v1/brand-quotes/context', 10400],
  ['GET', '/v1/brand-quotes', 18400],
  ['GET', '/v1/brand-quotes/test-record', 18400],
  ['POST', '/v1/brand-quotes', 73400],
  ['POST', '/v1/brand-quotes/test-record/accept', 68400],
  ['POST', '/v1/brand-quotes/test-record/decline', 68400],
  ['GET', '/v1/repair-quotes/context', 4800],
  ['GET', '/v1/repair-quotes', 10400],
  ['GET', '/v1/repair-quotes/test-record', 10400],
  ['POST', '/v1/repair-quotes', 59800],
  ['POST', '/v1/repair-quotes/test-record/accept', 67600],
  ['POST', '/v1/repair-quotes/test-record/decline', 66400],
  ['GET', '/v1/auction-quotes/test-record', 7400],
  ['POST', '/v1/auction-quotes/test-record/review', 28400],
] as const)('assigns Pricing %s %s a deadline of %s ms', (method, path, budget) => {
  expect(routeBudget('pricing', method, path)).toBe(budget);
});

it.each([
  ['GET', '/v1/consents', 10400],
  ['POST', '/v1/consents', 43000],
  ['POST', '/v1/consents/test-record/withdraw', 34400],
  ['GET', '/v1/consents/test-record/evidence/test-evidence', 26600],
] as const)('assigns Eligibility %s %s a deadline of %s ms', (method, path, budget) => {
  expect(routeBudget('eligibility', method, path)).toBe(budget);
});

it.each([
  ['/v1/seller/auctions', 10400],
  ['/v1/my-bids', 10400],
  ['/v1/prebid-operations/test-operation.1', 7400],
  ['/v1/auctions/test-record/my-prebid', 7400],
  ['/v1/auctions/test-record/operations/test-operation', 7400],
  ['/v1/auction-operations/by-key/test-operation.1', 7400],
  ['/v2/prebid-operations/test-operation.1', 10400],
  ['/v2/auctions/test-record/my-prebid', 10400],
  ['/v2/seller/auctions/test-record/policy', 10400],
  ['/v2/auctions/test-record/policy', 9200],
] as const)('assigns Auction GET %s the expected override (%s)', (path, budget) => {
  expect(routeBudget('auction', 'GET', path)).toBe(budget);
});

it.each([
  ['POST', '/v1/moderation/cases/test-record/claim', 31400],
  ['POST', '/v1/moderation/cases/test-record/release', 28400],
  ['POST', '/v1/moderation/cases/test-record/decisions', 34400],
  ['POST', '/v1/moderation/cases/test-record/appeals', 28400],
  ['GET', '/v1/moderation/cases', 10400],
  ['GET', '/v1/moderation/cases/test-record', 21400],
] as const)('assigns Trust %s %s the expected override (%s)', (method, path, budget) => {
  expect(routeBudget('trust', method, path)).toBe(budget);
});

it.each([
  ['GET', '/v1/orders', 7400],
  ['GET', '/v1/operations/test-record', 7400],
  ['GET', '/v1/orders/test-record', 12400],
  ['GET', '/v1/orders/test-record/intake', 12400],
  ['GET', '/v1/me/reservations', 12400],
] as const)('assigns Orders %s %s the expected override (%s)', (method, path, budget) => {
  expect(routeBudget('orders', method, path)).toBe(budget);
});

it.each([
  ['GET', '/v1/bid-notices', 7400],
  ['GET', '/v1/bid-notices/test-record', 8600],
  ['GET', '/v1/inbox', 16400],
  ['GET', '/v1/buying/readiness', 9800],
  ['PUT', '/v1/inbox/preferences', 25400],
  ['POST', '/v1/inbox/test-notice/read', 28400],
  ['POST', '/v1/inbox/test-notice/clear', 28400],
  ['GET', '/v1/inbox/preferences', 7400],
  ['GET', '/v1/buying/drafts', 7400],
  ['GET', '/v1/buying/drafts/test-record', 7400],
  ['POST', '/v1/buying/drafts/test-record/send', 7400],
  ['POST', '/v1/buying/drafts/test-record/accept', 7400],
  ['GET', '/v1/audit-references', 3700],
  ['GET', '/v1/audit-references/operations/test-record', 3700],
] as const)('assigns Communications %s %s the expected override (%s)', (method, path, budget) => {
  expect(routeBudget('communications', method, path)).toBe(budget);
});

// The business inbox (one shared notice list per business) has its own entries.
it.each([
  ['GET', '/v1/inbox/businesses/test-business', 13400],
  ['POST', '/v1/inbox/businesses/test-business/test-notice/read', 25400],
  ['POST', '/v1/inbox/businesses/test-business/test-notice/clear', 25400],
] as const)('assigns the Communications business inbox %s %s the expected override (%s)', (method, path, budget) => {
  expect(routeBudget('communications', method, path)).toBe(budget);
});

// A shop's diagnosis of a saved request, and the job an agreed price opens.
it.each([
  ['service-operations', 'GET', '/v1/service-cases', 7400],
  ['service-operations', 'PUT', '/v1/service-cases/test-record/diagnosis', 22400],
  ['orders', 'POST', '/v1/work-authority/jobs/from-quote', 69000],
] as const)('assigns %s %s %s the expected override (%s)', (service, method, path, budget) => {
  expect(routeBudget(service, method, path)).toBe(budget);
});

// Brand assessments and the business jobs list have their own entries.
it.each([
  ['GET', '/v1/brand-assessments/test-record', 8600],
  ['GET', '/v1/brand-assessments/test-record/operations/test-operation', 11600],
  ['POST', '/v1/brand-assessments/test-record/commands', 41800],
  ['GET', '/v1/business-jobs', 26000],
] as const)('assigns service operations brand assessments %s %s the expected override (%s)', (method, path, budget) => {
  expect(routeBudget('service-operations', method, path)).toBe(budget);
});

// Authorized work asks Orders for every current fact and has its own entries.
it.each([
  ['GET', '/v1/authorized-work/jobs', 9400],
  ['GET', '/v1/authorized-work/subjects/test-job', 9400],
  ['GET', '/v1/authorized-work/subjects/test-job/observations', 15400],
  ['GET', '/v1/authorized-work/subjects/test-job/quality', 18400],
  ['POST', '/v1/authorized-work/subjects/test-job/quality', 46400],
  ['GET', '/v1/authorized-work/operations/test-operation', 14400],
  ['POST', '/v1/authorized-work/commands', 62400],
  ['GET', '/v1/authorized-work/mine/test-job', 14400],
] as const)('assigns service operations authorized work %s %s the expected override (%s)', (method, path, budget) => {
  expect(routeBudget('service-operations', method, path)).toBe(budget);
});

// The service gives each peer call up to 2.5 s (request-assignments/dependencies.py), four in turn on a read
// and five on a choice, so the gateway must not cut the call off before the service answers for itself.
it('keeps the staff assignments budget above what the service allows its peers', () => {
  const pooledRead = 5000, local = 1200, peer = 2500;
  expect(routeBudget('service-operations', 'GET', '/v1/customization-assignments/test-record'))
    .toBeGreaterThanOrEqual(4 * peer + pooledRead + local);
  expect(routeBudget('service-operations', 'POST', '/v1/customization-assignments/test-record'))
    .toBeGreaterThanOrEqual(5 * peer + 2 * pooledRead + (2000 + 8 * 3000) + 2 * (2000 + 3 * 3000) + local);
});

it('assigns the customer service history read its own budget', () => {
  expect(routeBudget('service-operations', 'GET', '/v1/history/mine/test-job')).toBe(8600);
});

it.each([
  ['PUT', '/v1/directory/businesses/test-record', 28200],
  ['POST', '/v1/directory/choices', 31200],
  ['GET', '/v1/directory/businesses', 10150],
  ['GET', '/v1/directory/businesses/test-record', 6700],
  ['GET', '/v1/directory/providers/test-record', 6700],
  ['GET', '/v1/directory/choices/current', 6700],
  ['GET', '/v1/care-cases/current', 7200],
  ['GET', '/v1/cleaning/requests/test-record', 6700],
  ['POST', '/v1/cleaning/requests/test-record', 33700],
  ['GET', '/v1/cleaning/operations/test-record', 6700],
  ['GET', '/v1/cleaning/business', 6700],
  ['POST', '/v1/cleaning/business/test-record/quote', 32700],
  ['POST', '/v1/cleaning/business/test-record/approval', 32700],
  ['GET', '/v1/fit-measurement/context', 6700],
  ['POST', '/v1/fit-measurement/records', 33700],
  ['GET', '/v1/appointments', 6700],
  ['GET', '/v1/appointments/context', 7200],
  ['GET', '/v1/appointments/business', 6700],
  ['GET', '/v1/appointments/operations/test-record', 7200],
  ['POST', '/v1/appointments/commands', 36700],
  ['GET', '/v1/directory/maintenance/test-record/choices', 10200],
] as const)('assigns service operations %s %s the expected override (%s)', (method, path, budget) => {
  expect(routeBudget('service-operations', method, path)).toBe(budget);
});

it.each([
  ['identity', 'PATCH', '/v1/businesses/test-record', 200000, 298800, 200],
  ['catalog', 'GET', '/v1/discovery/watches', 1201, 2150, 200],
  ['catalog', 'GET', '/v1/customization-requests', 6201, 298800, 200],
  ['catalog', 'GET', '/v1/customization-requests/test-record', 6201, 14200, 200],
  ['catalog', 'GET', '/v1/customization-requests/test-record/revisions', 18000, 19200, 200],
  ['catalog', 'GET', '/v1/customization-operations/test-operation', 16000, 17200, 200],
  ['catalog', 'GET', '/v1/customization-requests/test-record/decision', 16000, 17200, 200],
  ['catalog', 'GET', '/v1/brand-decision-operations/test-operation', 16000, 17200, 200],
  ['orders', 'POST', '/v1/orders/test-record/transitions', 31401, 39400, 200],
  ['orders', 'POST', '/v1/orders/test-record/intake', 37401, 45400, 200],
  ['auction', 'POST', '/v1/auctions', 9601, 53600, 200],
  ['auction', 'PATCH', '/v1/auctions/test-record/rules', 6001, 55000, 200],
  ['catalog', 'POST', '/v1/customization-requests/test-record/decisions', 28701, 113700, 200],
  ['catalog', 'POST', '/v1/brand-decision-operations/test-record/resume', 23701, 74700, 200],
  ['catalog', 'GET', '/v1/customization-requests/test-record/decision-readiness', 13701, 21700, 200],
  ['catalog', 'GET', '/v1/listings/test-record/report-subject', 6201, 11200, 200],
  ['service-operations', 'GET', '/v1/intake/records', 4801, 12800, 200],
  ['service-operations', 'GET', '/v1/intake/records/test-record', 7201, 12200, 200],
  ['service-operations', 'POST', '/v1/intake/records', 6001, 41000, 201],
  ['service-operations', 'PUT', '/v1/intake/records/test-record', 6001, 38000, 200],
  ['service-operations', 'GET', '/v1/intake/records/test-record/evidence', 4801, 12800, 200],
  ['service-operations', 'GET', '/v1/intake/evidence/test-evidence', 4801, 14800, 200],
] as const)('returns %s %s %s after the former deadline', async (service, method, path, delay, budget, status) => {
  const body = { id: 'test-record' };
  const upstream = delayedResponse(delay, Response.json(body, { status }));
  const client = new Dependency(service, 'https://service.test');
  const pending = client.request(method, path, 'test-request');

  expect(AbortSignal.timeout).toHaveBeenCalledExactlyOnceWith(budget);
  await vi.advanceTimersByTimeAsync(delay);
  const response = await pending;
  expect(response).toBeInstanceOf(Response);
  expect((response as Response).status).toBe(status);
  expect(await (response as Response).json()).toEqual(body);
  expect(upstream).toHaveBeenCalledTimes(1);
});

it.each([
  // Buyer workspace caps Identity at 300 ms and runs the 600 ms sources in parallel.
  ['communications', 'GET', '/v1/buyer-workspace'],
  // Payment capability checks Identity and returns the unreleased result.
  ['communications', 'POST', '/v1/buying/payment'],
  // Public publication, availability and directory reads each run one query.
  ['catalog', 'GET', '/v1/listings/test-record/publication'],
  ['orders', 'GET', '/v1/listings/test-record/availability'],
  ['orders', 'GET', '/v1/watches/test-record/availability'],
  ['identity', 'GET', '/v1/businesses'],
  // Auction quote preview checks the principal and returns the fixed-price requirement.
  ['pricing', 'POST', '/v1/auction-quotes'],
] as const)('keeps the standard deadline for %s %s %s', (service, method, path) => {
  expect(routeBudget(service, method, path)).toBeUndefined();
});

it.each([
  ...addedRoutes,
  { service: 'pricing', method: 'POST', path: '/v1/auction-quotes', budget: 1200 },
])('$service $method $path expires at $budget ms', async ({ service, method, path, budget }) => {
  const upstream = delayedResponse(budget + 1, Response.json({ state: 'succeeded' }));

  const route = path.replace(/:[A-Za-z][A-Za-z0-9_]*/g, 'test-record');
  const client = new Dependency(service, 'https://service.test');
  let settled = false;
  const result = client.request(method, route + '?view=current', 'test-request').then(response => {
    settled = true;
    return response;
  });
  expect(AbortSignal.timeout).toHaveBeenCalledExactlyOnceWith(budget);
  await vi.advanceTimersByTimeAsync(budget - 1);
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await expect(result).resolves.toEqual({ kind: 'unavailable', dependency: service });
  await vi.advanceTimersByTimeAsync(1);
  expect(upstream).toHaveBeenCalledTimes(1);
});

it.each([
  ['GET', '/v1/brands/test-brand/compatibility', 2501, 8700],
  ['POST', '/v1/configurations/test-record/validate', 6201, 64200],
] as const)('returns Catalog %s %s after the previous deadline', async (method, path, delay, budget) => {
  const response = Response.json({ status: 'ok' });
  const upstream = delayedResponse(delay, response);
  const client = new Dependency('catalog', 'https://catalog.test');
  const pending = client.request(method, path, 'test-request');
  expect(AbortSignal.timeout).toHaveBeenCalledExactlyOnceWith(budget);
  await vi.advanceTimersByTimeAsync(delay);
  const result = await pending;
  expect(result).toBeInstanceOf(Response);
  expect((result as Response).status).toBe(200);
  expect(await (result as Response).json()).toEqual({ status: 'ok' });
  expect(upstream).toHaveBeenCalledTimes(1);
});

it.each([
  ['auction', '/v1/auctions/test-record/bids', 13201, 298800],
  ['auction', '/v1/auctions/test-record/maximum', 13201, 298800],
  ['trust', '/v1/moderation/reports', 4801, 33800],
] as const)('returns the receipt for %s %s after %s ms with a %s ms deadline', async (service, path, delay, budget) => {
  const receipt = { operation_id: 'test-operation', status: 'succeeded' };
  const status = service === 'trust' ? 201 : 200;
  const upstream = delayedResponse(delay, Response.json(receipt, { status }));
  const client = new Dependency(service, 'https://service.test');
  const pending = client.request('POST', path, 'test-request', {
    headers: { 'Idempotency-Key': receipt.operation_id },
  });
  expect(AbortSignal.timeout).toHaveBeenCalledExactlyOnceWith(budget);
  await vi.advanceTimersByTimeAsync(delay);
  const result = await pending;
  expect(result).toBeInstanceOf(Response);
  expect((result as Response).status).toBe(status);
  expect(await (result as Response).json()).toEqual(receipt);
  expect(upstream).toHaveBeenCalledTimes(1);
});

it('returns the stored customization reference after the former deadline', async () => {
  const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
  const upstream = delayedResponse(6201, new Response(png, { headers: { 'Content-Type': 'image/png' } }));
  const client = new Dependency('catalog', 'https://catalog.test');
  const pending = client.get('/v1/customization-requests/test-record/references/test-reference', 'test-request');
  expect(AbortSignal.timeout).toHaveBeenCalledExactlyOnceWith(19200);
  await vi.advanceTimersByTimeAsync(6201);
  const result = await pending;
  expect(result).toBeInstanceOf(Response);
  const response = result as Response;
  expect(response.status).toBe(200);
  expect(response.headers.get('Content-Type')).toBe('image/png');
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(png);
  expect(upstream).toHaveBeenCalledTimes(1);
});

it('limits added budgets to registered service, method and path combinations', () => {
  const shape = (path: string) => path.replace(/:[A-Za-z][A-Za-z0-9_]*/g, ':parameter');
  const registered = gatewayRegistrations.flatMap(endpoint =>
    endpoint.methods.map(method => [endpoint.service, method, shape(endpoint.path)]),
  );
  for (const { service, method, path } of addedRoutes) {
    expect(registered).toContainEqual([service, method, shape(path)]);
  }
});
