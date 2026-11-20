const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const ts = require('../../../../web/node_modules/typescript');
const root = resolve(__dirname, '../../../..');
const source = readFileSync(resolve(root, 'web/registrations/L20.ts'), 'utf8');
const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
const loaded = { exports: {} };
new Function('exports', output.outputText)(loaded.exports);
const { composeL20, default: registration } = loaded.exports;
const fragment = () => ({ lane: 'L20', namespace: 'sample', routes: [{ path: '/sample', roles: ['buyer'], area: 'account' }], dictionaries: { en: { title: 'Sample' }, ar: { title: 'نموذج' } }, gateway: [{ service: 'orders', path: '/v1/sample/:id', methods: ['GET'], roles: ['buyer'] }] });
test('missing metadata registers no speculative destination', () => {
  assert.deepEqual(registration.routes, []);
  assert.deepEqual(registration.gateway, []);
  assert.deepEqual(registration.slots, []);
});
test('composition preserves source and supplies byte bounds', () => {
  const input = fragment();
  const before = JSON.stringify(input);
  const result = composeL20([input]);
  assert.equal(JSON.stringify(input), before);
  assert.equal(result.gateway[0].maxBodyBytes, 65536);
  assert.equal(result.gateway[0].maxResponseBytes, 1048576);
  assert.equal(result.dictionaries.ar['sample.title'], 'نموذج');
});
test('concurrent composition has no shared registration state', async () => {
  const results = await Promise.all(Array.from({ length: 30 }, async () => composeL20([fragment()])));
  for (const result of results) assert.equal(result.routes.length, 1);
  assert.notEqual(results[0].routes, results[1].routes);
});
test('duplicate namespaces, paths and parameter aliases are refused', () => {
  assert.throws(() => composeL20([fragment(), fragment()]));
  const other = fragment(); other.namespace = 'other';
  assert.throws(() => composeL20([fragment(), other]));
  other.routes = []; other.gateway[0].path = '/v1/sample/:watch';
  assert.throws(() => composeL20([fragment(), other]));
});
test('invalid namespace, lane, permissions, path, destination and bounds fail closed', () => {
  for (const mutate of [
    value => { value.lane = 'L19'; },
    value => { value.namespace = '../sample'; },
    value => { value.routes[0].path = '/sample/../private'; },
    value => { value.gateway[0].roles = []; },
    value => { value.gateway[0].service = 'unknown'; },
    value => { value.gateway[0].path = '/internal/v3/sample'; },
    value => { value.gateway[0].forwardCookies = ['private']; },
    value => { value.gateway[0].maxBodyBytes = 0; },
    value => { value.gateway[0].methods = []; },
    value => { value.dictionaries.ar = {}; },
  ]) { const input = fragment(); mutate(input); assert.throws(() => composeL20([input])); }
});
test('migration and receiver activation plan remains additive and ordered', () => {
  const manifest = JSON.parse(readFileSync(resolve(root, 'contracts/registrations/L20.json'), 'utf8'));
  assert.deepEqual(manifest.contracts, []);
  assert.equal(manifest.composition.operation_lookup[0].operation_id, 'l20.registration.compose.v1');
  for (const fixture of Object.values(manifest.composition.fixtures)) {
    assert.deepEqual(Object.keys(fixture).sort(), manifest.composition.schemas.registration_envelope.required.slice().sort());
    assert.equal(fixture.operation_id, 'l20.registration.compose.v1');
  }
  const plan = manifest.composition.activation_order;
  assert.ok(plan.indexOf('subscribe_receivers') < plan.indexOf('enable_outbox_destinations'));
  assert.equal(manifest.composition.migration_policy.edit_applied, false);
  assert.equal(manifest.composition.migration_policy.cross_service_dependencies, false);
  assert.equal(manifest.composition.dependency_policy.unknown_result, 'pending');
  assert.equal(manifest.composition.dependency_policy.retry, 'same_operation_id');
  assert.ok(manifest.composition.dependency_policy.timeout_ms < manifest.composition.dependency_policy.total_budget_ms);
  for (const state of Object.values(manifest.composition.states)) assert.ok(state.en && state.ar);
});
test('full-module migration plan handles applied files, dependencies and absent fragments', () => {
  const { planL20Migrations } = loaded.exports;
  const first = { id: 'L20.first', service: 'orders', dependsOn: [], migrations: ['L20_0001_first.sql'] };
  const second = { id: 'L20.second', service: 'orders', dependsOn: ['L20.first'], migrations: ['L20_0002_second.sql'] };
  assert.deepEqual(planL20Migrations([], new Set()), []);
  assert.deepEqual(planL20Migrations([second, first], new Set(['orders/L20_0001_first.sql'])), ['orders/L20_0002_second.sql']);
  assert.throws(() => planL20Migrations([second], new Set()));
  assert.throws(() => planL20Migrations([{ ...first, dependsOn: ['L20.second'] }, second], new Set()));
  assert.throws(() => planL20Migrations([first, { ...second, service: 'catalog' }], new Set()));
  assert.throws(() => planL20Migrations([{ ...first, migrations: ['../L20_0001_first.sql'] }], new Set()));
});
test('timeout remains pending, circuit blocks calls and recovery keeps the same reference', async () => {
  let clock = 100, calls = 0, aborted = false;
  const invoke = loaded.exports.createL20Dependency({ timeoutMs: 5, failureThreshold: 1, resetMs: 30, now: () => clock });
  const unknown = await invoke('same-reference', 200, signal => {
    calls++; signal.addEventListener('abort', () => { aborted = true; });
    return new Promise(() => {});
  });
  assert.equal(unknown.state, 'pending'); assert.equal(aborted, true);
  const blocked = await invoke('same-reference', 200, async () => { calls++; });
  assert.equal(blocked.reason, 'circuit_open'); assert.equal(calls, 1);
  clock = 131;
  const recovered = await invoke('same-reference', 200, async () => 'current-result');
  assert.equal(recovered.state, 'ready'); assert.equal(recovered.operationId, unknown.operationId);
  const expired = await invoke('same-reference', 131, async () => { throw new Error('Must not run'); });
  assert.equal(expired.reason, 'budget_exhausted');
});
test('denied and stale provider results are preserved without guessed success or retry', async () => {
  const invoke = loaded.exports.createL20Dependency({ timeoutMs: 100, failureThreshold: 3, resetMs: 30 });
  for (const state of ['denied', 'stale']) {
    const result = await invoke('stable-action', Date.now() + 1000, async () => ({ state, revision: 2 }));
    assert.equal(result.value.state, state);
  }
  const result = await invoke('stable-action', Date.now() + 1000, async () => { throw new Error('Lost response'); });
  assert.equal(result.state, 'pending');
});

test('existing public registrations reserve URLs, namespaces, navigation and slots', () => {
  const existing = fragment(); existing.lane = 'L11';
  const input = fragment(); input.namespace = 'new';
  const before = JSON.stringify(existing);
  assert.throws(() => composeL20([input], [existing]), /Duplicate/);
  input.routes[0].path = '/sample/';
  assert.throws(() => composeL20([input], [existing]), /Duplicate/);
  input.routes = []; input.gateway[0].path = '/v1/sample/:watch';
  assert.throws(() => composeL20([input], [existing]), /Duplicate/);
  input.gateway = []; input.namespace = existing.namespace;
  assert.throws(() => composeL20([input], [existing]), /Duplicate/);
  assert.equal(JSON.stringify(existing), before);
  input.namespace = 'new';
  existing.navigation = [{ id: 'entry', href: '/sample', roles: ['buyer'], area: 'account', order: 1, label: { en: 'Sample', ar: 'نموذج' } }];
  input.navigation = [{ ...existing.navigation[0], href: '/new' }];
  input.routes = [{ path: '/new', roles: ['buyer'], area: 'account' }];
  assert.throws(() => composeL20([input], [existing]), /Duplicate/);
  input.navigation = [];
  existing.slots = [{ id: 'slot', target: 'buyer.dashboard', load: async () => ({ default: () => null }) }];
  input.slots = [...existing.slots];
  assert.throws(() => composeL20([input], [existing]), /Duplicate/);
});
test('migration service names cannot escape the service boundary', () => {
  for (const service of ['../orders', 'unknown', 'orders/private']) {
    assert.throws(() => loaded.exports.planL20Migrations([
      { id: 'L20.first', service, dependsOn: [], migrations: ['L20_0001_first.sql'] },
    ], new Set()), /Invalid migration service/);
  }
});
test('non-finite deadlines cannot invoke a dependency', async () => {
  const invoke = loaded.exports.createL20Dependency({ timeoutMs: 10, failureThreshold: 1, resetMs: 30 });
  for (const deadline of [NaN, Infinity, -Infinity]) {
    await assert.rejects(invoke('stable-action', deadline, async () => assert.fail('Unexpected call')), /finite deadline/);
  }
});
test('timeout wins over an abort listener returning a guessed result', async () => {
  const invoke = loaded.exports.createL20Dependency({ timeoutMs: 5, failureThreshold: 1, resetMs: 30 });
  const result = await invoke('stable-action', Date.now() + 1000, signal => new Promise(resolve => {
    signal.addEventListener('abort', () => resolve('guessed-result'));
  }));
  assert.equal(result.state, 'pending');
  assert.equal(result.operationId, 'stable-action');
});

test('installed registrations retain existing overlaps and reserve them against additions', () => {
  const existing = Array.from({ length: 12 }, (_, index) => {
    const file = resolve(root, `web/registrations/L${String(index).padStart(2, '0')}.ts`);
    const entry = { exports: {} };
    const compiled = ts.transpileModule(readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    }).outputText;
    new Function('exports', 'require', compiled)(entry.exports, name => {
      if (name.endsWith('.css')) return {};
      assert.ok(name.endsWith('.json'), `Unexpected import: ${name}`);
      return JSON.parse(readFileSync(resolve(root, 'web/registrations', name), 'utf8'));
    });
    return entry.exports.default;
  });
  const before = JSON.stringify(existing);
  const quotes = existing.flatMap(entry => entry.gateway ?? []).filter(endpoint =>
    endpoint.path === '/v1/quotes' && endpoint.methods.includes('POST'));
  assert.ok(quotes.length > 1, 'Installed quote registrations overlap');
  assert.deepEqual(composeL20([], existing), registration);
  assert.equal(composeL20([fragment()], existing).routes.length, 1);
  const collision = fragment();
  collision.gateway[0] = { ...quotes[0], methods: ['POST'] };
  assert.throws(() => composeL20([collision], existing), /Duplicate registration/);
  assert.equal(JSON.stringify(existing), before);
});
