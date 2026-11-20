const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, mkdirSync, readFileSync, copyFileSync, rmSync, existsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { resolve, join } = require('node:path');
const { pathToFileURL } = require('node:url');
const ts = require('../../../../web/node_modules/typescript');

const root = resolve(__dirname, '../../../..');
const lanes = Array.from({ length: 26 }, (_, index) => `L${String(index).padStart(2, '0')}`);
const registration = lane => ({
  lane, namespace: `lane-${lane.toLowerCase()}`, routes: [],
  dictionaries: { en: {}, ar: {} }, gateway: [], slots: [],
});

test('compatibility gate reflects the installed runtime consumer boundary', () => {
  const runtime = { exports: {} };
  const runtimeSource = readFileSync(join(root, 'web/registry-loader.ts'), 'utf8');
  new Function('exports', 'require', ts.transpileModule(runtimeSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText)(runtime.exports, () => ({ registrations: [] }));
  const local = { exports: {} };
  new Function('exports', ts.transpileModule(
    readFileSync(join(root, 'web/registrations/L20.ts'), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS } },
  ).outputText)(local.exports);
  const admits = lane => {
    try {
      runtime.exports.validateRegistrations([registration(lane)]);
      return true;
    } catch {
      return false;
    }
  };
  const result = local.exports.checkL20Discovery([
    { path: 'web/registry-loader.ts', admits },
  ]);
  assert.ok(result.blockedConsumers.includes('web/scripts/generate-nav.mjs'));
  assert.equal(result.blockedConsumers.includes('web/registry-loader.ts'),
    lanes.some(lane => !admits(lane)));
  assert.equal(result.state, 'unavailable');
});

test('runtime discovery preserves installed registrations when L20 is omitted', () => {
  const source = readFileSync(join(root, 'web/registry-loader.ts'), 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  });
  const entries = lanes.slice(0, 12).map(registration);
  const loaded = { exports: {} };
  new Function('exports', 'require', output.outputText)(loaded.exports, name => {
    assert.equal(name, './registry.generated');
    return { registrations: entries };
  });
  assert.deepEqual(loaded.exports.validateRegistrations(entries), entries);
  assert.equal(existsSync(join(root, 'web/registrations/L20.ts')), true);
  assert.equal(existsSync(join(root, 'contracts/registrations/L20.json')), true);
});

test('installed generation and runtime compose safely with absent L20 fragments', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'l20-discovery-test-'));
  try {
    mkdirSync(join(folder, 'web/scripts'), { recursive: true });
    mkdirSync(join(folder, 'web/registrations'), { recursive: true });
    mkdirSync(join(folder, 'contracts/registrations'), { recursive: true });
    copyFileSync(join(root, 'web/scripts/generate-nav.mjs'), join(folder, 'web/scripts/generate-nav.mjs'));
    await import(pathToFileURL(join(folder, 'web/scripts/generate-nav.mjs')).href);
    assert.deepEqual(JSON.parse(readFileSync(join(folder, 'web/contracts.generated.json'), 'utf8')), []);
    const index = readFileSync(join(folder, 'web/registry.generated.ts'), 'utf8');
    assert.equal(index.includes('./registrations/L20'), false);
    const generated = { exports: {} };
    new Function('exports', ts.transpileModule(index, {
      compilerOptions: { module: ts.ModuleKind.CommonJS },
    }).outputText)(generated.exports);
    const runtime = { exports: {} };
    new Function('exports', 'require', ts.transpileModule(
      readFileSync(join(root, 'web/registry-loader.ts'), 'utf8'),
      { compilerOptions: { module: ts.ModuleKind.CommonJS } },
    ).outputText)(runtime.exports, () => generated.exports);
    assert.deepEqual(runtime.exports.registeredRoutes, []);
    assert.deepEqual(runtime.exports.gatewayRegistrations, []);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('published discovery contract covers the complete range and rejects malformed lanes', () => {
  const manifest = JSON.parse(readFileSync(join(root, 'contracts/registrations/L20.json'), 'utf8'));
  const contract = manifest.composition.discovery_contract;
  const admits = new RegExp(contract.lane_pattern);
  assert.equal(contract.schema_version, 'l20.discovery.v1');
  assert.equal(contract.connected_proof, 'deferred');
  assert.equal(contract.missing_fragment, 'unavailable');
  assert.equal(contract.generated_indexes, 'uncommitted');
  assert.deepEqual(contract.consumers, ['web/registry-loader.ts', 'web/scripts/generate-nav.mjs']);
  for (const lane of lanes) assert.equal(admits.test(lane), true, lane);
  for (const lane of contract.fixtures.accepted) assert.equal(admits.test(lane), true, lane);
  for (const lane of contract.fixtures.denied) assert.equal(admits.test(lane), false, lane);
  for (let index = 26; index < 100; index++) assert.equal(admits.test(`L${index}`), false);
});


test('activation requires every discovery consumer before metadata or destinations', () => {
  const { composition } = JSON.parse(readFileSync(join(root, 'contracts/registrations/L20.json'), 'utf8'));
  assert.deepEqual(composition.discovery_contract.activation_requirement, {
    all_consumers_required: true,
    minimum_lane: 'L00',
    maximum_lane: 'L25',
    on_incompatible_consumer: 'unavailable',
  });
  assert.equal(composition.activation_order[0], 'validate_discovery_consumers');
  assert.ok(composition.activation_order.indexOf('validate_metadata') > 0);
});

test('compatibility gate refuses absent, duplicate, throwing and partial consumers', () => {
  const source = readFileSync(join(root, 'web/registrations/L20.ts'), 'utf8');
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const loaded = { exports: {} };
  new Function('exports', output.outputText)(loaded.exports);
  const { checkL20Discovery } = loaded.exports;
  const paths = ['web/registry-loader.ts', 'web/scripts/generate-nav.mjs'];
  const complete = paths.map(path => ({ path, admits: lane => /^L(0[0-9]|1[0-9]|2[0-5])$/.test(lane) }));
  assert.deepEqual(checkL20Discovery(complete), { state: 'ready', blockedConsumers: [] });
  assert.deepEqual(checkL20Discovery([]), { state: 'unavailable', blockedConsumers: paths });
  for (const admits of [
    lane => /^L(0[0-9]|1[01])$/.test(lane),
    () => true,
    () => { throw new Error('Unavailable'); },
  ]) {
    assert.deepEqual(checkL20Discovery([{ path: paths[0], admits }, complete[1]]), {
      state: 'unavailable', blockedConsumers: [paths[0]],
    });
  }
  assert.equal(checkL20Discovery([...complete, complete[0]]).state, 'unavailable');
  assert.equal(checkL20Discovery(complete.slice(0, 1)).state, 'unavailable');
});


test('delivered fragments expose the installed compatibility gap without altering existing registrations', () => {
  const { spawnSync } = require('node:child_process');
  const folder = mkdtempSync(join(tmpdir(), 'l20-registration-test-'));
  try {
    for (const path of ['web/scripts', 'web/registrations', 'contracts/registrations']) {
      mkdirSync(join(folder, path), { recursive: true });
    }
    copyFileSync(join(root, 'web/scripts/generate-nav.mjs'), join(folder, 'web/scripts/generate-nav.mjs'));
    for (const [fixture, destination] of [
      ['web/registrations/L20.ts', 'web/registrations/L20.ts'],
      ['contracts/registrations/L20.json', 'contracts/registrations/L20.json'],
    ]) copyFileSync(join(root, fixture), join(folder, destination));
    const generation = spawnSync(process.execPath, [join(folder, 'web/scripts/generate-nav.mjs')], { encoding: 'utf8' });
    assert.equal(generation.status, 1);
    assert.match(generation.stderr, /Invalid contract registration/);
    const candidate = { exports: {} };
    new Function('exports', ts.transpileModule(readFileSync(join(folder, 'web/registrations/L20.ts'), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS },
    }).outputText)(candidate.exports);
    const runtimeSource = ts.transpileModule(readFileSync(join(root, 'web/registry-loader.ts'), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS },
    }).outputText;
    assert.throws(() => new Function('exports', 'require', runtimeSource)({}, () => ({
      registrations: [candidate.exports.default],
    })), /Invalid or duplicate registration namespace/);
    assert.equal(existsSync(join(root, 'web/registrations/L20.ts')), true);
    assert.equal(existsSync(join(root, 'contracts/registrations/L20.json')), true);

    // Withhold both incompatible fragments and preserve a current public registration.
    rmSync(join(folder, 'web/registrations/L20.ts'));
    rmSync(join(folder, 'contracts/registrations/L20.json'));
    const { writeFileSync } = require('node:fs');
    const existing = registration('L00');
    existing.routes = [{ path: '/synthetic-existing', roles: ['public'], area: 'storefront' }];
    writeFileSync(join(folder, 'web/registrations/L00.ts'), `export default ${JSON.stringify(existing)};`);
    const safeGeneration = spawnSync(process.execPath, [join(folder, 'web/scripts/generate-nav.mjs')], { encoding: 'utf8' });
    assert.equal(safeGeneration.status, 0, safeGeneration.stderr);
    const index = readFileSync(join(folder, 'web/registry.generated.ts'), 'utf8');
    const generated = { exports: {} };
    new Function('exports', 'require', ts.transpileModule(index, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    }).outputText)(generated.exports, name => {
      assert.equal(name, './registrations/L00');
      const entry = { exports: {} };
      new Function('exports', ts.transpileModule(readFileSync(join(folder, 'web/registrations/L00.ts'), 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS },
      }).outputText)(entry.exports);
      return entry.exports;
    });
    const runtime = { exports: {} };
    new Function('exports', 'require', runtimeSource)(runtime.exports, () => generated.exports);
    assert.deepEqual(runtime.exports.registeredRoutes, existing.routes);
    assert.deepEqual(runtime.exports.gatewayRegistrations, []);
    assert.deepEqual(JSON.parse(readFileSync(join(folder, 'web/contracts.generated.json'), 'utf8')), []);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
