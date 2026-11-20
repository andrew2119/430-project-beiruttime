import type { Registration } from '../registry-types';

/** Compose supplied metadata without inventing destinations for missing modules. */
export function composeL20(fragments: readonly Registration[], existing: readonly Registration[] = []): Registration {
  const result: Registration = {
    lane: 'L20', namespace: 'lane-twenty', routes: [], navigation: [],
    dictionaries: { en: {}, ar: {} }, gateway: [], slots: [],
  };
  const namespaces = new Set<string>();
  const routes = new Set<string>();
  const navigation = new Set<string>();
  const slots = new Set<string>();
  const endpoints = new Set<string>();
  const services = new Set(['identity', 'catalog', 'auction', 'pricing', 'orders',
    'eligibility', 'trust', 'service-operations', 'communications']);
  const unique = (seen: Set<string>, key: string) => {
    if (seen.has(key)) throw new Error('Duplicate registration');
    seen.add(key);
  };
  const path = (value: string) => {
    if (!/^\/[a-zA-Z0-9_:/-]*$/.test(value) || value.includes('//') || value.includes('..')) {
      throw new Error('Invalid registration path');
    }
    return value.replace(/:[a-zA-Z0-9_]+/g, ':parameter').replace(/\/$/, '') || '/';
  };
  const roles = (values: readonly string[]) => {
    if (!values.length || values.some(value => !['public', 'buyer', 'private_seller', 'dealer', 'brand', 'operator'].includes(value))) {
      throw new Error('Invalid registration permissions');
    }
  };
  // Reserve published keys, including overlaps already present in the input.
  for (const entry of existing) {
    namespaces.add(entry.namespace);
    for (const route of entry.routes) routes.add(path(route.path));
    for (const item of entry.navigation ?? []) navigation.add(item.id);
    for (const slot of entry.slots ?? []) slots.add(slot.id);
    for (const endpoint of entry.gateway ?? []) {
      for (const method of endpoint.methods) endpoints.add(`${method}:${path(endpoint.path)}`);
    }
  }
  for (const fragment of fragments) {
    if (fragment.lane !== 'L20' || !/^[a-z][a-z0-9-]*$/.test(fragment.namespace)) {
      throw new Error('Invalid lane namespace');
    }
    unique(namespaces, fragment.namespace);
    if (Object.keys(fragment.dictionaries.en).sort().join('|') !== Object.keys(fragment.dictionaries.ar).sort().join('|')) {
      throw new Error('Translation keys differ');
    }
    for (const locale of ['en', 'ar'] as const) {
      for (const [key, value] of Object.entries(fragment.dictionaries[locale])) {
        result.dictionaries[locale][`${fragment.namespace}.${key}`] = value;
      }
    }
    for (const route of fragment.routes) {
      unique(routes, path(route.path)); roles(route.roles);
      result.routes.push({ ...route, roles: [...route.roles] });
    }
    for (const entry of fragment.navigation ?? []) {
      unique(navigation, entry.id); path(entry.href); roles(entry.roles);
      if (!fragment.routes.some(route => route.path === entry.href)) throw new Error('Navigation requires a registered route');
      result.navigation!.push({ ...entry, roles: [...entry.roles], label: { ...entry.label } });
    }
    for (const slot of fragment.slots ?? []) {
      unique(slots, slot.id); result.slots!.push({ ...slot });
    }
    for (const endpoint of fragment.gateway ?? []) {
      const normalized = path(endpoint.path);
      roles(endpoint.roles);
      if (!services.has(endpoint.service) || !endpoint.path.startsWith('/v1/') || !endpoint.methods.length || endpoint.forwardCookies?.length) {
        throw new Error('Invalid gateway destination');
      }
      for (const method of endpoint.methods) {
        if (!['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(method)) throw new Error('Invalid gateway method');
        unique(endpoints, `${method}:${normalized}`);
      }
      for (const budget of [endpoint.maxBodyBytes, endpoint.maxResponseBytes]) {
        if (budget !== undefined && (!Number.isInteger(budget) || budget < 1 || budget > 16 * 1024 * 1024)) {
          throw new Error('Invalid gateway byte budget');
        }
      }
      result.gateway!.push({ ...endpoint, roles: [...endpoint.roles], methods: [...endpoint.methods],
        maxBodyBytes: endpoint.maxBodyBytes ?? 65536, maxResponseBytes: endpoint.maxResponseBytes ?? 1048576 });
    }
  }
  return result;
}

// Absent producer metadata exposes no routes, slots or command destinations.
export default composeL20([]);

export type MigrationModule = {
  id: string; service: string; dependsOn: readonly string[]; migrations: readonly string[];
};

/** Order full modules within one service; never rewrite an applied migration. */
export function planL20Migrations(modules: readonly MigrationModule[], applied: ReadonlySet<string>): string[] {
  const byId = new Map<string, MigrationModule>();
  const files = new Set<string>();
  for (const entry of modules) {
    if (!/^L(0\d|1\d|2[0-5])\.[a-z][a-z0-9.-]*$/.test(entry.id) || byId.has(entry.id)) throw new Error('Invalid migration entry');
    if (!['identity', 'catalog', 'auction', 'pricing', 'orders', 'eligibility', 'trust', 'service-operations', 'communications'].includes(entry.service)) throw new Error('Invalid migration service');
    byId.set(entry.id, entry);
    for (const file of entry.migrations) {
      if (!new RegExp(`^${entry.id.slice(0, 3)}_[0-9]{4}_[a-z0-9_]+\\.sql$`).test(file) || files.has(`${entry.service}/${file}`)) throw new Error('Invalid migration filename');
      files.add(`${entry.service}/${file}`);
    }
    if (entry.migrations.join('|') !== [...entry.migrations].sort().join('|')) throw new Error('Migrations must be ordered');
  }
  const done = new Set<string>(), visiting = new Set<string>(), plan: string[] = [];
  const visit = (entry: MigrationModule) => {
    if (done.has(entry.id)) return;
    if (visiting.has(entry.id)) throw new Error('Cyclic migration dependency');
    visiting.add(entry.id);
    for (const id of entry.dependsOn) {
      const dependency = byId.get(id);
      if (!dependency || dependency.service !== entry.service) throw new Error('Missing service-local migration dependency');
      visit(dependency);
    }
    visiting.delete(entry.id); done.add(entry.id);
    for (const file of entry.migrations) {
      const key = `${entry.service}/${file}`;
      if (!applied.has(key)) plan.push(key);
    }
  };
  for (const entry of [...modules].sort((a, b) => a.id.localeCompare(b.id))) visit(entry);
  return plan;
}

export type DependencyResult<T> = { state: 'ready'; value: T; operationId: string } |
  { state: 'pending' | 'unavailable'; operationId: string; reason: string };

/** One bounded attempt per stable reference; an uncertain outcome remains pending. */
export function createL20Dependency(options: {
  timeoutMs: number; failureThreshold: number; resetMs: number; now?: () => number;
}) {
  if (![options.timeoutMs, options.failureThreshold, options.resetMs].every(value => Number.isInteger(value) && value > 0)) throw new Error('Invalid dependency limits');
  const now = options.now ?? Date.now;
  let failures = 0, openUntil = 0;
  return async function invoke<T>(operationId: string, deadline: number, call: (signal: AbortSignal) => Promise<T>): Promise<DependencyResult<T>> {
    if (!operationId.trim()) throw new Error('A stable action reference is required');
    if (!Number.isFinite(deadline)) throw new Error('A finite deadline is required');
    const remaining = deadline - now();
    if (remaining <= 0 || now() < openUntil) return { state: 'unavailable', operationId, reason: remaining <= 0 ? 'budget_exhausted' : 'circuit_open' };
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => { reject(new Error('Dependency timeout')); controller.abort(); }, Math.min(options.timeoutMs, remaining));
      });
      const value = await Promise.race([Promise.resolve().then(() => call(controller.signal)), timeout]);
      failures = 0; openUntil = 0;
      return { state: 'ready', value, operationId };
    } catch {
      failures += 1;
      if (failures >= options.failureThreshold) openUntil = now() + options.resetMs;
      return { state: 'pending', operationId, reason: 'response_unknown' };
    } finally { if (timer !== undefined) clearTimeout(timer); }
  };
}

export type DiscoveryConsumer = {
  path: string;
  admits: (lane: string) => boolean;
};

/** Require both consumers to enforce the complete published lane boundary. */
export function checkL20Discovery(consumers: readonly DiscoveryConsumer[]): {
  state: 'ready' | 'unavailable'; blockedConsumers: string[];
} {
  const required = ['web/registry-loader.ts', 'web/scripts/generate-nav.mjs'];
  const accepted = Array.from({ length: 26 }, (_, index) => `L${String(index).padStart(2, '0')}`);
  const denied = [
    ...Array.from({ length: 74 }, (_, index) => `L${index + 26}`),
    'L-1', 'L1', 'L001', '../L20',
  ];
  const blockedConsumers = required.filter(path => {
    const matches = consumers.filter(consumer => consumer.path === path);
    if (matches.length !== 1) return true;
    try {
      return accepted.some(lane => matches[0].admits(lane) !== true) ||
        denied.some(lane => matches[0].admits(lane) !== false);
    } catch {
      return true;
    }
  });
  return { state: blockedConsumers.length ? 'unavailable' : 'ready', blockedConsumers };
}
