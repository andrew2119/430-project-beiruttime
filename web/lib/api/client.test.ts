import { afterEach, expect, it, vi } from 'vitest';
import { request, requestValidated } from './client';

afterEach(() => vi.unstubAllGlobals());

const page = (name: string) => ({ items: [{ id: name }] });
type Fetch = (path: string, init: RequestInit) => Promise<Response>;

/** A server that tags every answer and says 304 when the tag it is shown still holds. */
function server() {
  const state = { version: 1 };
  const fetch = vi.fn<Fetch>(async (_, init) => {
    if (init.method) return Response.json({ done: true });
    const tag = `"v${state.version}"`;
    return new Headers(init.headers).get('If-None-Match') === tag
      ? new Response(null, { status: 304 })
      : Response.json(page(`v${state.version}`), { headers: { ETag: tag } });
  });
  vi.stubGlobal('fetch', fetch);
  const asked = (call: number) => new Headers(fetch.mock.calls[call]?.[1].headers).get('If-None-Match');
  return { state, fetch, asked };
}

const list = (name: string) => `/api/web/v1/catalog/v1/discovery/watches?case=${name}`;

it('asks whether a kept list changed and reuses it on a 304', async () => {
  const { asked } = server();
  expect(await requestValidated(list('kept'))).toEqual(page('v1'));
  expect(await requestValidated(list('kept'))).toEqual(page('v1'));
  expect(asked(0)).toBeNull();
  expect(asked(1)).toBe('"v1"');
});

it('shows the new list when the server says it changed', async () => {
  const { state } = server();
  expect(await requestValidated(list('changed'))).toEqual(page('v1'));
  state.version = 2;
  expect(await requestValidated(list('changed'))).toEqual(page('v2'));
});

it('forgets a kept list once the server stops validating it', async () => {
  const { fetch, asked } = server();
  await requestValidated(list('plain'));
  fetch.mockImplementation(async () => Response.json(page('plain')));
  expect(await requestValidated(list('plain'))).toEqual(page('plain'));
  await requestValidated(list('plain'));
  expect(asked(1)).toBe('"v1"');
  expect(asked(2)).toBeNull();
});

it('never sends a validator on an ordinary read', async () => {
  const { asked } = server();
  await request(list('ordinary'));
  await request(list('ordinary'));
  expect(asked(1)).toBeNull();
});

it('never keeps or validates a read that carries a credential', async () => {
  const { asked } = server();
  const headers = { Authorization: 'Bearer test-only' };
  await requestValidated(list('private'), { headers });
  await requestValidated(list('private'), { headers });
  await requestValidated(list('private'));
  expect(asked(1)).toBeNull();
  expect(asked(2)).toBeNull();
});

it('empties the store on any write from the tab, even a failed one', async () => {
  const { fetch, asked } = server();
  await requestValidated(list('write'));
  await request('/api/web/v1/identity/logout', { method: 'POST' });
  await requestValidated(list('write'));
  expect(asked(2)).toBeNull();
  fetch.mockImplementationOnce(async () => new Response(null, { status: 500 }));
  await expect(request('/api/web/v1/identity/logout', { method: 'POST' })).rejects.toMatchObject({ status: 500 });
  await requestValidated(list('write'));
  expect(asked(4)).toBeNull();
});

it('asks again in full when a write ran while a read waited for its 304', async () => {
  const { fetch, asked } = server();
  await requestValidated(list('race'));
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  fetch.mockImplementationOnce(async () => { await held; return new Response(null, { status: 304 }); });
  const waiting = requestValidated(list('race'));
  await request('/api/web/v1/identity/logout', { method: 'POST' });
  release();
  expect(await waiting).toEqual(page('v1'));
  expect(asked(3)).toBeNull();
  await requestValidated(list('race'));
  expect(asked(4)).toBeNull();
});

it('answers null for a 204, so an answer with nothing to say is not an outage', async () => {
  vi.stubGlobal('fetch', vi.fn<Fetch>(async () => new Response(null, { status: 204 })));
  await expect(request('/api/web/v1/identity/v1/accounts/refresh', { method: 'POST' })).resolves.toBeNull();
});
