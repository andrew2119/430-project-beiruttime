import { Dependency } from './dependency';
import sampleList from '../../../packages/contracts-identity/accounts/sample-accounts.v1.json';
import type { ServiceName, ServiceStatus } from '@/lib/api/types';
// Closed destinations, never a caller-supplied proxy URL. Domain BFF handlers live in modules/.
export const serviceNames: ServiceName[] = ['identity','catalog','auction','pricing','orders','eligibility','trust','communications','service-operations'];
export const dependencies = new Map(serviceNames.map((name, index) => [name, new Dependency(name,
  process.env[`${name.toUpperCase().replaceAll('-', '_')}_API_URL`] ?? `http://127.0.0.1:${8101 + index}`)]));
// Sample-account entry has its own budget and breaker, so its refusals never make ordinary
// sign-in or principal calls unavailable. Named identity for its route budget.
// It admits one whole sample set at once, because the kit opens one tab per role and the
// class may open them all together; nothing waits in a queue, so an entry beyond that is
// refused at once and its sample tab retries it quietly. The demo set is the largest: its four
// kit roles, its brand approver and assessor and the Operator tab. The bound is the size of the
// largest listed set plus the Operator tab, read from the one sample list Identity also enforces, so a
// new sample tab can never leave a whole set refused.
// Identity's 429 for a spent entry budget is its answer, passed through as itself: it is
// neither a 503 nor a failure, so guessing a key can never open this breaker in front of
// the right key.
const listedPerSet = new Map<string, number>();
for (const entry of sampleList.accounts as { set: string }[]) listedPerSet.set(entry.set, (listedPerSet.get(entry.set) ?? 0) + 1);
export const sampleEntryConcurrency = Math.max(...listedPerSet.values()) + 1;
export const sampleEntry = new Dependency('identity', dependencies.get('identity')!.origin, 1200, sampleEntryConcurrency, 10000, 0);
export async function serviceStatus(name: ServiceName, requestId: string): Promise<ServiceStatus> {
  const response = await dependencies.get(name)!.get('/health/ready', requestId);
  return { service: name, status: response instanceof Response && response.ok ? 'ready' : 'unavailable' };
}
export function requestId(request: Request): string {
  const supplied = request.headers.get('X-Request-ID') ?? '';
  return /^[a-zA-Z0-9_-]{1,64}$/.test(supplied) ? supplied : crypto.randomUUID();
}
export const privateHeaders = (id: string) => ({ 'Cache-Control': 'no-store', 'X-Request-ID': id });
export async function statusResponse(request: Request) {
  const id = requestId(request);
  return Response.json({ services: await Promise.all(serviceNames.map(name => serviceStatus(name, id))), checked_at: new Date().toISOString() },
    { headers: privateHeaders(id) });
}
