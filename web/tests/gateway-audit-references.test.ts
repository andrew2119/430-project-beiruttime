import { expect, it } from 'vitest';
import { gatewayRegistrations } from '@/registry-loader';
import { pathMatches } from '../gateway/forward';
import { routeBudget } from '../gateway/route-budgets';

const id = '00000000-0000-4000-8000-000000000001';
// Each call the audit page makes, with its caller, the service that serves it and who may reach it.
const calls = [
  ['communications', '/v1/audit-references', 'features/audit-references/read.ts:13', ['operator']],
  ['communications', `/v1/audit-references/operations/${id}`, 'features/audit-references/read.ts:19', ['operator']],
  ['identity', '/v2/businesses', 'features/audit-references/read.ts:25', ['public']],
] as const;

it('routes every audit page read to a registered gateway entry with its access', () => {
  for (const [service, path, caller, roles] of calls) {
    const parts = path.split('/').slice(1);
    const entry = gatewayRegistrations.find(e => e.service === service && e.methods.includes('GET') && pathMatches(e.path, parts));
    expect(entry, `${service} GET ${path} from ${caller}`).toBeDefined();
    expect([...entry!.roles].sort(), `${service} GET ${path} from ${caller}`).toEqual([...roles].sort());
  }
});

it('gives an audit read time for two identity checks and one owner wait', () => {
  for (const [, path] of calls.slice(0, 2)) expect(routeBudget('communications', 'GET', path)).toBe(2 * 800 + 900 + 1200);
});
