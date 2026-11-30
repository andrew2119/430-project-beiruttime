import { expect, it } from 'vitest';
import { gatewayRegistrations } from '@/registry-loader';
import { pathMatches } from '../gateway/forward';

const id = '00000000-0000-4000-8000-000000000001';
// Each v2 identity path the business pages call that the identity service serves, with the caller.
const calls = [
  ['GET', '/v2/businesses', 'features/business/reads.ts:13', ['public']],
  ['GET', '/v2/businesses', 'features/business/directory.tsx:41', ['public']],
  ['GET', '/v2/businesses/manage/records', 'features/business/directory.tsx:46', ['operator']],
  ['GET', `/v2/businesses/${id}/memberships`, 'features/business/platform-membership.tsx:35', ['dealer', 'brand', 'operator']],
  ['GET', '/v2/private-review-choices', 'features/business/review-choices.ts:30', ['operator']],
  ['GET', '/v2/private-reviews', 'features/business/reads.ts:26', ['operator']],
  ['GET', '/v2/private-reviews/mine', 'features/business/reads.ts:31', ['buyer', 'private_seller', 'operator']],
  ['GET', `/v2/private-reviews/${id}`, 'features/business/review-history.tsx:19', ['buyer', 'private_seller', 'operator']],
  ['GET', '/v2/businesses/mine', 'features/business/mine.ts:17', ['buyer', 'private_seller', 'dealer', 'brand', 'operator']],
  ['GET', `/v2/business-staff/workspaces/${id}`, 'features/business/membership.tsx:58', ['dealer', 'brand']],
  ['POST', `/v2/business-staff/workspaces/${id}/people`, 'features/business/colleague-finder.tsx:12', ['dealer', 'brand']],
  ['POST', '/v2/business-staff/commands', 'features/business/membership.tsx:26', ['dealer', 'brand']],
  ['GET', `/v2/business-operations/${id}`, 'features/business/operation-v2.ts:88', ['dealer', 'brand', 'operator']],
] as const;

it('routes every served v2 business page call to a registered identity gateway entry with its method and access', () => {
  for (const [method, path, caller, roles] of calls) {
    const parts = path.split('/').slice(1);
    const entry = gatewayRegistrations.find(e => e.service === 'identity' && e.methods.includes(method) && pathMatches(e.path, parts));
    expect(entry, `${method} ${path} from ${caller}`).toBeDefined();
    expect([...entry!.roles].sort(), `${method} ${path} from ${caller}`).toEqual([...roles].sort());
  }
});
