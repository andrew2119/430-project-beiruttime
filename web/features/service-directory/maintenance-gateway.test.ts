import { expect, it } from 'vitest';
import { gatewayRegistrations } from '@/registry-loader';
import { pathMatches } from '@/gateway/forward';
import { directoryPath, movementPath } from './api';

const id = '00000000-0000-4000-8000-000000000001';
const service = (base: string) => base.split('/')[4];
const served = (base: string, path: string) => (base + path).split('/').slice(5);

// Each business-only call the Official care maintenance pages make, with the caller and who may make it.
const calls = [
  ['GET', directoryPath, `/maintenance/${id}`, 'features/service-directory/maintenance.tsx:17', ['brand', 'dealer']],
  ['PUT', directoryPath, `/businesses/${id}`, 'features/service-directory/maintenance.tsx:49', ['brand', 'dealer']],
  ['GET', directoryPath, `/maintenance/${id}/choices`, 'features/authorized-work/requests.tsx', ['brand', 'dealer']],
  ['GET', movementPath, `/maintenance/${id}`, 'features/movement-option/offering.tsx:17', ['brand']],
  ['PUT', movementPath, `/${id}`, 'features/movement-option/offering.tsx:64', ['brand']],
] as const;

it('lets a business read and save its own Official care entry and movement options through the gateway', () => {
  for (const [method, base, path, caller, roles] of calls) {
    const parts = served(base, path);
    const entry = gatewayRegistrations.find(e => e.service === service(base) && e.methods.includes(method) && pathMatches(e.path, parts));
    expect(entry, `${method} ${base}${path} from ${caller}`).toBeDefined();
    expect([...entry!.roles].sort(), `${method} ${base}${path} from ${caller}`).toEqual([...roles].sort());
  }
});
