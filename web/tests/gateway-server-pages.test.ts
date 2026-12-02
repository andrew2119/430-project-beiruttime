import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import profile from '../../packages/contracts-identity/public-profile/fixtures/success-response.v1.json';

// Each page call goes through the real gateway registrations; only the service at the far end is stood in.
const services = vi.hoisted(() => ({ identity: vi.fn(), catalog: vi.fn(), orders: vi.fn(), trust: vi.fn(), communications: vi.fn() }));
vi.mock('@/lib/bff/status', () => ({
  dependencies: new Map(Object.entries(services).map(([name, call]) => [name, { request: call }])),
  serviceNames: Object.keys(services), requestId: () => 'server-pages-proof',
  privateHeaders: (id: string) => ({ 'Cache-Control': 'no-store', 'X-Request-ID': id }),
}));
vi.mock('@/shell/access-context', () => ({ useAccessContext: () => ({ fingerprint: 'visitor' }) }));
// A signed-in page call carries the session's bearer token, as the identity session does.
const session = vi.hoisted(() => ({ token: 'buyer-session-token' }));
vi.mock('@/features/identity/session', async () => {
  const { request } = await import('@/lib/api/client');
  return {
    authenticatedRequest: (path: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      headers.set('Authorization', `Bearer ${session.token}`);
      return request(path, { ...init, headers });
    },
    useSession: () => null, signInHref: () => '/login',
  };
});
import { forward } from '../gateway/forward';
import { sellerRead } from '../features/seller-profile/read';
import { questionsRead } from '../features/listing-questions/view';
import { recipientRead } from '../features/payout-recipients/read';
import { statusRead } from '../features/two-factor/transport';
import { request } from '../lib/api/client';

const seller = '00000000-0000-4000-8000-000000000016';
const listing = '00000000-0000-4000-8000-000000000022';
const questions = '/api/web/v1/communications/v1/listing-questions/' + listing;

function upstream(service: keyof typeof services) {
  const calls = services[service].mock.calls as unknown as [string, string, string, { headers: HeadersInit }][];
  return calls.map(([method, path, , init]) => {
    const headers = new Headers(init.headers);
    return { method, path, authorization: headers.get('Authorization'), language: headers.get('Accept-Language') };
  });
}

beforeEach(() => {
  for (const call of Object.values(services)) call.mockReset();
  session.token = 'buyer-session-token';
  vi.stubEnv('BT_PUBLIC_WEB_ORIGINS', 'https://beirut.test');
  vi.stubGlobal('fetch', vi.fn((path: string, init: RequestInit) => {
    const [, , , , service, ...rest] = new URL(path, 'https://beirut.test').pathname.split('/');
    return forward(new Request('https://beirut.test' + path, init), { params: Promise.resolve({ service, path: rest }) });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

function principal(roles: string[]) {
  services.identity.mockImplementation(async () => Response.json({ actor: { subject_id: 'buyer-1', organization_id: null }, roles }));
}
const page = { items: [], page: 0, total: 0, watch_id: 'watch-22', source_revision: 3, can_ask: true, can_answer: false, can_moderate: false, assigned_question_ids: [], unlisted: [] };

it('reaches the public seller profile for a visitor who is not signed in', async () => {
  services.identity.mockResolvedValue(Response.json({ ...profile, subject_id: seller, operation_id: 'profile-read-1' }));
  const answer = await sellerRead(seller, 1, 'profile-read-1').ask(new AbortController().signal);
  expect(answer.state).toBe('ready');
  expect(upstream('identity')).toEqual([
    { method: 'GET', path: `/v1/public-profiles/${seller}?page=1&operation_id=profile-read-1`, authorization: null, language: null },
  ]);
});

it('accepts a seller profile whose sales, reviews and listings are unavailable', async () => {
  services.identity.mockResolvedValue(Response.json({
    ...profile, subject_id: seller, operation_id: 'profile-read-2',
    sales: { state: 'unavailable', released_count: null },
    reviews: { state: 'unavailable', distribution: null },
    listings: { ...profile.listings, state: 'unavailable', items: [], total: null },
  }));
  const answer = await sellerRead(seller, 1, 'profile-read-2').ask(new AbortController().signal);
  expect(answer.state).toBe('ready');
  expect(answer.sales.state).toBe('unavailable');
  expect(answer.listings.state).toBe('unavailable');
});

it('keeps the public seller profile read-only', async () => {
  const response = await fetch(`/api/web/v1/identity/v1/public-profiles/${seller}`, { method: 'POST', headers: { Origin: 'https://beirut.test' } });
  expect(response.status).toBe(404);
  expect(services.identity).not.toHaveBeenCalled();
});

it('lets a signed-in buyer read the questions of a listing', async () => {
  principal(['buyer']);
  services.communications.mockImplementation(async () => Response.json(page));
  const answer = await questionsRead(listing, 0).ask(new AbortController().signal);
  expect(answer).toEqual(page);
  expect(upstream('identity')).toEqual([{ method: 'GET', path: '/internal/v1/principal', authorization: 'Bearer buyer-session-token', language: null }]);
  expect(upstream('communications')).toEqual([{ method: 'GET', path: `/v1/listing-questions/${listing}?page=0`, authorization: 'Bearer buyer-session-token', language: null }]);
});

it('lets a signed-in buyer check matching answers, ask, and look up the result', async () => {
  principal(['buyer']);
  const receipt = { operation_id: 'ask-22', question_id: 'question-22', state: 'held', revision: 1 };
  services.communications.mockImplementation(async (_method: string, path: string) => Response.json(path.endsWith('/suggest') ? { items: [], total: 0, page: 0 } : receipt));
  const headers = { Authorization: 'Bearer buyer-session-token', Origin: 'https://beirut.test', 'Content-Type': 'application/json' };
  const command = { operation_id: 'ask-22', kind: 'ask', watch_id: 'watch-22', source_revision: 3, expected_revision: 0, question_id: 'question-22', text: 'Is the bracelet original?' };
  expect(await request(`${questions}/suggest`, { method: 'POST', headers, body: JSON.stringify({ text: 'original?', page: 0 }) })).toEqual({ items: [], total: 0, page: 0 });
  expect(await request(`${questions}/commands`, { method: 'POST', headers, body: JSON.stringify(command) })).toEqual(receipt);
  expect(await request(`${questions}/operations/ask-22`, { headers: { Authorization: headers.Authorization } })).toEqual(receipt);
  expect(upstream('communications').map(({ method, path, authorization }) => [method, path, authorization])).toEqual([
    ['POST', `/v1/listing-questions/${listing}/suggest`, 'Bearer buyer-session-token'],
    ['POST', `/v1/listing-questions/${listing}/commands`, 'Bearer buyer-session-token'],
    ['GET', `/v1/listing-questions/${listing}/operations/ask-22`, 'Bearer buyer-session-token'],
  ]);
  const sent = services.communications.mock.calls[1] as unknown as [string, string, string, { body: Uint8Array }];
  expect(JSON.parse(new TextDecoder().decode(sent[3].body))).toEqual(command);
});

it('asks a visitor to sign in before questions, without reaching communications', async () => {
  const response = await fetch(questions, {});
  expect(response.status).toBe(401);
  expect(services.identity).not.toHaveBeenCalled();
  expect(services.communications).not.toHaveBeenCalled();
});

it('refuses roles outside buyers and sellers the questions read', async () => {
  principal(['operator']);
  await expect(questionsRead(listing, 0).ask(new AbortController().signal)).rejects.toMatchObject({ status: 403, code: 'forbidden' });
  expect(services.communications).not.toHaveBeenCalled();
});

it('lets a platform operator open a question review and refuses it to buyers and sellers without reaching communications', async () => {
  const review = `${questions}/review/question-22?reports_page=0&appeals_page=0`;
  for (const roles of [['buyer'], ['buyer', 'private_seller'], ['buyer', 'dealer']]) {
    principal(roles);
    const refused = await fetch(review, { headers: { Authorization: 'Bearer buyer-session-token' } });
    expect(refused.status).toBe(403);
  }
  expect(services.communications).not.toHaveBeenCalled();
  principal(['buyer', 'operator']);
  services.communications.mockResolvedValue(Response.json({ id: 'question-22', state: 'reported', reports_total: 1 }));
  const opened = await fetch(review, { headers: { Authorization: 'Bearer buyer-session-token' } });
  expect(opened.status).toBe(200);
  expect(upstream('communications')).toEqual([
    { method: 'GET', path: `/v1/listing-questions/${listing}/review/question-22?reports_page=0&appeals_page=0`, authorization: 'Bearer buyer-session-token', language: null },
  ]);
  expect(await fetch(`${questions}/review/question-22`, { method: 'POST', headers: { Authorization: 'Bearer buyer-session-token', Origin: 'https://beirut.test' } })).toMatchObject({ status: 404 });
});

const recipients = '/api/web/v1/orders/v1/payout-recipients';
const recipientScope = { owner: 'seller-session', subject: 'buyer-1', organization: null };
const saved = { schema_version: 1, operation_id: null, subject_id: 'buyer-1', watch_id: null, actor_id: 'buyer-1', organization_id: null, expected_revision: null, state: 'succeeded', revision: 0, pending_reason: null, next_actor: null, next_review_at: null };

it('lets a private seller read their own payout recipient', async () => {
  principal(['buyer', 'private_seller']);
  services.orders.mockImplementation(async () => Response.json(saved));
  const answer = await recipientRead(recipientScope).ask(new AbortController().signal);
  expect(answer).toEqual(saved);
  expect(upstream('orders')).toEqual([{ method: 'GET', path: '/v1/payout-recipients', authorization: 'Bearer buyer-session-token', language: null }]);
});

it('reads and saves a business payout account under the selected business', async () => {
  principal(['buyer', 'dealer']);
  const business = { ...saved, organization_id: 'shop-1' };
  services.orders.mockImplementation(async () => Response.json(business));
  const answer = await recipientRead({ ...recipientScope, organization: 'shop-1' }).ask(new AbortController().signal);
  expect(answer).toEqual(business);
  const headers = { Authorization: 'Bearer buyer-session-token', Origin: 'https://beirut.test', 'Content-Type': 'application/json' };
  expect((await fetch(`${recipients}?organization_id=shop-1`, { method: 'POST', headers, body: '{}' })).status).toBe(200);
  expect(upstream('orders')).toEqual([
    { method: 'GET', path: '/v1/payout-recipients?organization_id=shop-1', authorization: 'Bearer buyer-session-token', language: null },
    { method: 'POST', path: '/v1/payout-recipients?organization_id=shop-1', authorization: 'Bearer buyer-session-token', language: null },
  ]);
});

it('refuses a payout recipient read to a buyer without reaching orders', async () => {
  principal(['buyer']);
  await expect(recipientRead(recipientScope).ask(new AbortController().signal)).rejects.toMatchObject({ status: 403, code: 'forbidden' });
  expect(services.orders).not.toHaveBeenCalled();
});

it('passes a business account\'s payout account change to orders, which checks that it is the owner', async () => {
  services.orders.mockImplementation(async () => Response.json(saved));
  const headers = { Authorization: 'Bearer buyer-session-token', Origin: 'https://beirut.test', 'Content-Type': 'application/json' };
  for (const roles of [['buyer', 'dealer'], ['buyer', 'brand']]) {
    principal(roles);
    expect((await fetch(recipients, { method: 'POST', headers, body: '{}' })).status).toBe(200);
  }
  expect(upstream('orders').map(call => call.path)).toEqual(['/v1/payout-recipients', '/v1/payout-recipients']);
});

it('passes a release to orders for the team member role only', async () => {
  services.orders.mockImplementation(async () => Response.json({}));
  const headers = { Authorization: 'Bearer buyer-session-token', Origin: 'https://beirut.test', 'Content-Type': 'application/json' };
  const releases = '/api/web/v1/orders/v1/releases';
  const one = `${releases}/00000000-0000-4000-8000-000000000022`;
  for (const roles of [['buyer'], ['buyer', 'private_seller'], ['buyer', 'dealer'], ['buyer', 'brand']]) {
    principal(roles);
    expect((await fetch(releases, { method: 'POST', headers, body: '{}' })).status).toBe(403);
    expect((await fetch(one, { headers })).status).toBe(403);
  }
  expect(services.orders).not.toHaveBeenCalled();
  principal(['buyer', 'operator']);
  expect((await fetch(releases, { method: 'POST', headers, body: '{}' })).status).toBe(200);
  expect((await fetch(one, { headers })).status).toBe(200);
  expect(upstream('orders').map(call => call.path)).toEqual(['/v1/releases', '/v1/releases/00000000-0000-4000-8000-000000000022']);
});

it('asks a visitor to sign in before the payout recipient, without reaching orders', async () => {
  const response = await fetch(recipients, {});
  expect(response.status).toBe(401);
  expect(services.identity).not.toHaveBeenCalled();
  expect(services.orders).not.toHaveBeenCalled();
});

it('forwards a private seller\'s payout recipient change and its lookup to orders, and keeps the private path closed', async () => {
  principal(['buyer', 'private_seller']);
  services.orders.mockImplementation(async () => Response.json(saved));
  const headers = { Authorization: 'Bearer buyer-session-token', Origin: 'https://beirut.test', 'Content-Type': 'application/json' };
  const lookup = `${recipients}/operations/00000000-0000-4000-8000-000000000021`;
  expect((await fetch(recipients, { method: 'POST', headers, body: '{}' })).status).toBe(200);
  expect((await fetch(lookup, { headers })).status).toBe(200);
  expect(upstream('orders')).toEqual([
    { method: 'POST', path: '/v1/payout-recipients', authorization: 'Bearer buyer-session-token', language: null },
    { method: 'GET', path: '/v1/payout-recipients/operations/00000000-0000-4000-8000-000000000021', authorization: 'Bearer buyer-session-token', language: null },
  ]);
  services.orders.mockClear();
  expect((await fetch('/api/web/v1/orders/internal/v1/payout-recipients', { headers })).status).toBe(404);
  principal(['buyer']);
  expect((await fetch(recipients, { method: 'POST', headers, body: '{}' })).status).toBe(403);
  expect((await fetch(lookup, { headers })).status).toBe(403);
  expect(services.orders).not.toHaveBeenCalled();
});

it('reaches identity for the signed-in account\'s own second factor, and never its internal consume path', async () => {
  const status = { schema_version: 1, revision: 3, state: 'enabled' };
  services.identity.mockImplementation(async (_method: string, path: string) => path === '/v1/two-factor'
    ? Response.json(status) : Response.json({ actor: { subject_id: 'buyer-1', organization_id: null }, roles: ['buyer', 'private_seller'] }));
  expect(await statusRead('seller-session').ask(new AbortController().signal)).toEqual(status);
  const headers = { Authorization: 'Bearer buyer-session-token', Origin: 'https://beirut.test', 'Content-Type': 'application/json' };
  expect((await fetch('/api/web/v1/identity/v1/two-factor', { method: 'POST', headers, body: '{}' })).status).toBe(200);
  expect(upstream('identity').filter(call => call.path === '/v1/two-factor')).toEqual([
    { method: 'GET', path: '/v1/two-factor', authorization: 'Bearer buyer-session-token', language: null },
    { method: 'POST', path: '/v1/two-factor', authorization: 'Bearer buyer-session-token', language: null },
  ]);
  services.identity.mockClear();
  expect((await fetch('/api/web/v1/identity/internal/v1/two-factor/consume', { method: 'POST', headers, body: '{}' })).status).toBe(404);
  expect(upstream('identity').some(call => call.path.includes('consume'))).toBe(false);
});
