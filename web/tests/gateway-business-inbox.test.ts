import { expect, it, vi } from 'vitest';
import { gatewayRegistrations } from '@/registry-loader';
import { pathMatches } from '@/gateway/forward';
import { businessInboxBase, businessInboxRead } from '@/features/inbox/reads';

const { request } = vi.hoisted(() => ({ request: vi.fn<(url: string, options?: unknown) => Promise<object>>(async () => ({})) }));
vi.mock('@/features/identity/session', () => ({ authenticatedRequest: request }));

const id = '00000000-0000-4000-8000-000000000001';

it('lets signed-in staff read, mark and clear their business notices through the gateway', async () => {
  await businessInboxRead('staff-scope', id, null).ask(new AbortController().signal);
  const calls = [
    ['GET', request.mock.calls[0][0]],
    ['POST', `${businessInboxBase(id)}/${id}/read`],
    ['POST', `${businessInboxBase(id)}/${id}/clear`],
  ] as const;
  for (const [method, url] of calls) {
    const [, , , , service, ...parts] = url.split('/');
    const entry = gatewayRegistrations.find(e => e.service === service && e.methods.includes(method) && pathMatches(e.path, parts));
    expect(entry, `${method} ${url}`).toBeDefined();
    expect(entry!.roles, `${method} ${url}`).toContain('dealer');
    expect(entry!.roles, `${method} ${url}`).toContain('brand');
    expect(entry!.roles, `${method} ${url}`).not.toContain('public');
  }
});
