import manifest from '../../contracts/registrations/L19.json';
import type { Registration } from '../registry-types';
import consent from '../../services/eligibility/modules/consent/module.json';
import contacts from '../../services/identity/modules/contacts/module.json';
import reviews from '../../services/identity/modules/private-review/module.json';
import identity from './L01';
import business from './L02';

type Gateway = NonNullable<Registration['gateway']>[number];
export type ModuleMetadata = { id: string; operations: readonly string[] };

const empty: Registration = {
  lane: 'L19', namespace: 'runtime-composition', routes: [], navigation: [],
  dictionaries: { en: {}, ar: {} }, gateway: [], slots: [],
};

// Only published operations from present modules can extend existing registrations.
// Existing owners retain their URLs and permissions, including narrower permissions.
export function composeRegistration(
  modules: readonly ModuleMetadata[], existing: readonly Registration[],
): Registration {
  const occupied = new Set(existing.flatMap(entry => (entry.gateway ?? []).flatMap(route =>
    route.methods.map(method => `${route.service}:${method}:${route.path.replace(/:[^/]+/g, ':id')}`))));
  const gateway: Gateway[] = [];
  const present = new Set<string>();
  for (const metadata of modules) {
    if (present.has(metadata.id)) throw new Error('Duplicate module registration');
    present.add(metadata.id);
    for (const id of metadata.operations) {
      const operation = manifest.operations.find(item => item.id === id && item.module === metadata.id);
      if (!operation) throw new Error('Unknown module operation');
      const methods = operation.methods.filter(method => {
        const key = `${operation.service}:${method}:${operation.path.replace(/:[^/]+/g, ':id')}`;
        if (occupied.has(key)) return false;
        occupied.add(key);
        return true;
      });
      if (methods.length) gateway.push({
        service: operation.service as Gateway['service'], path: operation.path,
        methods: methods as Gateway['methods'], roles: operation.roles as Gateway['roles'],
        maxBodyBytes: manifest.budget.max_body_bytes,
        maxResponseBytes: manifest.budget.max_response_bytes,
      });
    }
  }
  return { ...empty, gateway };
}

// Resolve the operation lookup against the modules shipped with this service snapshot.
export function registrationFromMetadata(
  metadata: readonly { id: string; routes?: readonly string[] }[],
  existing: readonly Registration[],
): Registration {
  return composeRegistration(metadata.filter(module => module.routes?.length).map(module => ({
    id: module.id,
    operations: manifest.operations.filter(operation => operation.module === module.id)
      .map(operation => operation.id),
  })), existing);
}

export default registrationFromMetadata([consent, contacts, reviews], [identity, business]);
