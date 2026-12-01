import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ESLint } from 'eslint';
import { cleanupBoundaryHash, isCleanupBlob, legacyUiIssues } from './check-foundation-boundary.mjs';
import { acceptedOneSystem, audit, oneSystemIssues } from './one-system.mjs';
import { componentDocsIssues } from './component-docs.mjs';
import { acceptedCeilings, anchoredCopies, git as gitAt, mainBases, predates, reviewedRecord, sourcesAt } from './lint-design/anchors.mjs';
import { acceptedRecord, recordCeilingIssues } from './lint-design/census.mjs';
import { readRecorded } from './lint-design/index.mjs';
import { INTERFACE_CHECKS, RATCHET_CHECKS, SEMANTIC_PLUGIN, SEMANTIC_RULES, TOKEN_OWNER, LEGACY_MOTION_OWNER, declaredLayers, inspectSource, threeReferences, LAZY_THREE_OWNER } from './ui-source.mjs';
export { INTERFACE_CHECKS, RATCHET_CHECKS, LONG_TIMES, LAYER_SLOTS, MOTION_OWNER, LEGACY_MOTION_OWNER, LEGACY_MOTION_HASH, cssDeclarations, declaredLayers, inspectSource } from './ui-source.mjs';
export { metadataIssues, motionTokenMs } from './ui-syntax.mjs';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const LEDGER = 'web/tests/ui-rules-baseline.json';
/** Per-file count ceilings for checks whose debt survives edits to the same file. */
export const RATCHETS = 'web/scripts/lint-design/ratchets.json';
export const hashSource = source => createHash('sha256').update(source).digest('hex');
const production = path => /\.(?:[cm]?[jt]sx?|css)$/.test(path) && !/\.(?:test|spec|d)\.[^.]+$|(?:^|\/)vitest\.config\.|\.generated\./.test(path) && !path.split('/').some(part => ['node_modules', '.next', 'tests', 'scripts', 'public'].includes(part));
export function sourceFiles(root = ROOT) {
  const files = [];
  const walk = folder => {
    if (!existsSync(join(root, folder))) return;
    for (const entry of readdirSync(join(root, folder), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) { if (!['node_modules', '.next', 'tests', 'scripts', 'public'].includes(entry.name)) walk(path); }
      else if (production(path)) files.push(path);
    }
  };
  walk('web'); walk('packages/ui/src'); return files.sort();
}
function linter(root = ROOT) {
  return new ESLint({
    cwd: root,
    overrideConfigFile: join(ROOT, 'web/eslint.config.mjs'),
    ruleFilter: ({ ruleId }) => ruleId.startsWith('jsx-a11y/'),
    overrideConfig: [{
      basePath: root, files: ['**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}'],
      plugins: { 'jsx-a11y': SEMANTIC_PLUGIN },
      languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
      rules: SEMANTIC_RULES,
    }],
  });
}
export function census(root = ROOT) {
  const head = headSources();
  const layers = existsSync(join(root, TOKEN_OWNER)) ? declaredLayers(readFileSync(join(root, TOKEN_OWNER), 'utf8')) : new Set();
  return Object.fromEntries(sourceFiles(root).map(file => {
    const source = readFileSync(join(root, file), 'utf8');
    const blob = createHash(head.algorithm).update(`blob ${Buffer.byteLength(source)}\0`).update(source).digest('hex');
    return [file, { sha256: hashSource(source), counts: inspectSource(file, source, { layers, legacyMotionAllowed:head.files.get(file) === blob || isCleanupBlob(file,blob,head.files.get(file)) }) }];
  }));
}
export async function semanticCensus(root = ROOT) {
  const files = sourceFiles(root).filter(file => /\.[cm]?[jt]sx?$/.test(file));
  if (!files.length) return {};
  const result = {};
  for (const entry of await linter(root).lintFiles(files)) {
    const messages = entry.messages.filter(message => message.ruleId?.startsWith('jsx-a11y/'));
    if (messages.length) result[relative(root, entry.filePath)] = messages.length;
  }
  return result;
}
export async function measure(root = ROOT) {
  const result = census(root);
  for (const [file, count] of Object.entries(await semanticCensus(root))) result[file].counts['jsx-a11y'] = count;
  return result;
}
const git = (root, args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
let cachedHead;
function headSources() {
  const revision = git(ROOT, ['rev-parse', 'HEAD']).trim();
  if (cachedHead?.revision === revision) return cachedHead;
  const files = new Map(git(ROOT, ['ls-tree', '-r', revision, '--', 'web', 'packages/ui/src']).trim().split('\n').filter(Boolean).map(line => {
    const [, hash, file] = /^\d+ blob ([\da-f]+)\t(.+)$/.exec(line);
    return [file, hash];
  }));
  return cachedHead = { revision, files, algorithm:git(ROOT, ['rev-parse', '--show-object-format']).trim() };
}
/** Read source bytes from main itself, not from changed/untracked files. Semantic
 * lint uses the proposed census policy while preserving those exact main bytes. */
export async function measureReference(ref = 'main', root = ROOT) {
  const files = git(root, ['ls-tree', '-r', '--name-only', ref, '--', 'web', 'packages/ui/src']).trim().split('\n').filter(production);
  const tokenSource = git(root, ['show', `${ref}:${TOKEN_OWNER}`]);
  const layers = declaredLayers(tokenSource), result = {}, semantic = linter(root);
  for (const file of files) {
    const source = git(root, ['show', `${ref}:${file}`]);
    // Exact reference bytes describe existing consumers, never a new proposal.
    const counts = inspectSource(file, source, { layers, legacyMotionAllowed:true });
    if (/\.[cm]?[jt]sx?$/.test(file)) {
      const [linted] = await semantic.lintText(source, { filePath: join(root, file) });
      const number = linted.messages.filter(message => message.ruleId?.startsWith('jsx-a11y/')).length;
      if (number) counts['jsx-a11y'] = number;
    }
    if (Object.keys(counts).length) result[file] = { sha256: hashSource(source), counts };
  }
  return result;
}
/** The hash-ledger part of a measurement: every check but the ratchets, which keep their own ceilings. */
export function ledgerDebt(measured) {
  const result = {};
  for (const [file, { sha256, counts }] of Object.entries(measured)) {
    const kept = Object.fromEntries(Object.entries(counts).filter(([check]) => !RATCHET_CHECKS.includes(check)));
    if (Object.keys(kept).length) result[file] = { sha256, counts: kept };
  }
  return result;
}
/** Hash-ledger debt lapses on any edit; ratchet debt is a per-file ceiling that only goes down. */
export function regressions(current, ledger = {}, strict = false, ratchets = {}) {
  const failures = [];
  for (const [file, { sha256, counts }] of Object.entries(current)) {
    const before = ledger[file], allowed = !strict && before?.sha256 === sha256 ? before.counts : {};
    for (const [check, count] of Object.entries(counts)) {
      if (!(check in INTERFACE_CHECKS)) failures.push(`${file}: unregistered interface check ${check}`);
      if (RATCHET_CHECKS.includes(check)) {
        const ceiling = strict ? 0 : ratchets[check]?.[file] ?? 0;
        if (count > ceiling) failures.push(`${file}: ${check} ${count} > ${ceiling} (the ratchet ceiling only goes down)`);
        continue;
      }
      if (count > (allowed?.[check] ?? 0)) failures.push(`${file}: ${check} ${count} > ${allowed?.[check] ?? 0}${check === 'bt-style-opaque' ? ' (unreadable indirection requires line-by-line review)' : ''}${before && before.sha256 !== sha256 ? ' (changed file must be clean)' : ''}`);
    }
  }
  for (const [file, entry] of Object.entries(ledger)) for (const [check, count] of Object.entries(entry.counts)) if ((current[file]?.counts[check] ?? 0) < count) failures.push(`${file}: lower the recorded ${check} count to ${current[file]?.counts[check] ?? 0}`);
  for (const check of RATCHET_CHECKS) for (const [file, ceiling] of Object.entries(ratchets[check] ?? {})) if ((current[file]?.counts[check] ?? 0) < ceiling) failures.push(`${file}: lower the ${check} ceiling in ${RATCHETS} to ${current[file]?.counts[check] ?? 0}${current[file]?.counts[check] ? '' : ' by removing the entry'}`);
  return failures;
}
/** A ceiling may be lowered or removed, never raised or added beyond the last accepted copy. */
export function ratchetIssues(ratchets, accepted) {
  const failures = [];
  for (const check of Object.keys(ratchets.checks ?? {})) if (!RATCHET_CHECKS.includes(check)) failures.push(`${RATCHETS}: ${check} is not a ratchet check`);
  for (const check of RATCHET_CHECKS) for (const [file, ceiling] of Object.entries(ratchets.checks?.[check] ?? {})) {
    if (!Number.isSafeInteger(ceiling) || ceiling < 1) failures.push(`${RATCHETS}: ${check} ceiling for ${file} must be a positive whole number`);
    else if (ceiling > (accepted[check]?.[file] ?? 0)) failures.push(`${RATCHETS}: ${check} ceiling for ${file} cannot grow past ${accepted[check]?.[file] ?? 0}`);
  }
  return failures;
}
/**
 * The accepted ceilings: per check, no more than any anchored copy of the ratchet file allows,
 * and, for a check main's copy does not hold, no more than main's bytes measure.
 */
export function acceptedRatchets(ratchets, root = ROOT) {
  const listed = new Set(RATCHET_CHECKS.flatMap(check => Object.keys(ratchets.checks?.[check] ?? {})));
  const read = (data, check) => { const bound = data.checks?.[check]; return bound && typeof bound === 'object' ? bound : null; };
  const measure = base => {
    const counts = Object.fromEntries(RATCHET_CHECKS.map(check => [check, {}]));
    for (const [file, source] of sourcesAt(root, base, ['web', 'packages/ui/src'], file => listed.has(file))) {
      const found = inspectSource(file, source, { legacyMotionAllowed:true });
      for (const check of RATCHET_CHECKS) if (found[check]) counts[check][file] = found[check];
    }
    return counts;
  };
  return acceptedCeilings(anchoredCopies(root, RATCHETS), RATCHET_CHECKS, read, measure);
}
export function ledgerRegressions(candidate, accepted) {
  const failures = [];
  for (const [file, entry] of Object.entries(candidate)) {
    if (!accepted[file] || cleanupBoundaryHash(file,accepted[file].sha256) !== entry.sha256) failures.push(`${file}: baseline file/hash cannot be added or replaced`);
    if (!entry.counts || !Object.keys(entry.counts).length) failures.push(`${file}: remove an empty baseline entry`);
    for (const [check, count] of Object.entries(entry.counts ?? {})) if (!(check in INTERFACE_CHECKS) || RATCHET_CHECKS.includes(check) || !Number.isSafeInteger(count) || count < 1 || count > (accepted[file]?.counts[check] ?? 0)) failures.push(`${file}: baseline ${check} cannot grow or return`);
  }
  return failures;
}
/**
 * The two committed ceilings of the ledger: `initial`, the copy that first held it, and
 * `accepted`, HEAD's copy. Each copy taken before the ledger's reviewed re-record is read as the
 * re-record (lint-design/anchors.mjs), so the re-record is the initial ceiling from then on;
 * `first` keeps the copy the ledger was first added with, as its provenance.
 */
export function committedHistory(root = ROOT) {
  const added = git(root, ['log', '--reverse', '--diff-filter=A', '--format=%H', '--', LEDGER]).trim().split('\n')[0];
  if (!added) return null;
  const reviewed = reviewedRecord(root, LEDGER), first = JSON.parse(git(root, ['show', `${added}:${LEDGER}`]));
  let accepted = {};
  try { accepted = JSON.parse(git(root, ['show', `HEAD:${LEDGER}`])); } catch { /* A committed deletion is an empty ceiling, never a reset. */ }
  return { initial: predates(root, reviewed, added) ? reviewed.data : first, accepted: predates(root, reviewed, 'HEAD') ? reviewed.data : accepted, first };
}
export function verifyMeasurements(current, ledger, { initial, accepted }, strict = false, ratchets = {}) {
  return [...regressions(current, ledger, strict, ratchets), ...ledgerRegressions(ledger, initial), ...ledgerRegressions(ledger, accepted)];
}
/** The spacing gate keeps its own module and per-file record. It runs from here as soon as its
 * module is on the tree, and once main holds the module it may not leave. */
export const SPACING_GATE = Object.freeze({ check: 'bt-spacing-token', module: 'web/scripts/check-spacing.mjs' });
/**
 * The spacing gate's failures. Its record is held to the anchored ceiling, never to the branch's
 * own commits: no more than any anchored copy of the record allows, and, while main holds no
 * copy, no more than the gate measures in main's bytes.
 * @param {string} [root]
 * @param {any} [gate] the loaded gate module; read from the tree when omitted
 */
export async function spacingGateIssues(root = ROOT, gate) {
  const { check, module } = SPACING_GATE;
  if (!gate) {
    if (!existsSync(join(root, module))) {
      const landed = mainBases(root).some(base => { try { gitAt(root, ['cat-file', '-e', `${base}:${module}`]); return true; } catch { return false; } });
      return landed ? [`${module}: ${check} the spacing gate is on main and cannot be removed`] : [];
    }
    gate = await import(pathToFileURL(join(root, module)).href);
  }
  if (gate.SPACING_CHECK !== check) return [`${module}: the spacing gate must report ${check}`];
  const current = gate.measureSpacing(root);
  const ledger = JSON.parse(readFileSync(join(root, gate.SPACING_LEDGER), 'utf8'));
  const read = data => (data && typeof data === 'object' && !Array.isArray(data) ? data : null);
  const measure = base => {
    const sources = Object.fromEntries(sourcesAt(root, base, ['web', 'packages/ui/src'], production));
    const clean = gate.spacingProperties(sources), counts = {};
    for (const [file, source] of Object.entries(sources)) {
      const found = gate.spacingIssues(file, source, clean).length;
      if (found) counts[file] = found;
    }
    return { [check]: counts };
  };
  const accepted = acceptedCeilings(anchoredCopies(root, gate.SPACING_LEDGER), [check], read, measure)[check];
  return gate.spacingRegressions(current, ledger, accepted);
}
export const RULE_COUNT = 95;
/** Check both advertised-check directions and reject any unregistered emitted key.
 * This parser is also used by mutation tests, not just by a snapshot of today's law. */
export function rulebookIssues(law, emitted = []) {
  const rows = [...law.matchAll(/^\| (BT-UI-\d\d) \|(.+)\|$/gm)].map(([, id, rest]) => ({ id, check: rest.split('|').at(-1).trim() }));
  const problems = [], advertised = new Map();
  if (rows.length !== RULE_COUNT || new Set(rows.map(row => row.id)).size !== RULE_COUNT) problems.push(`The rulebook must retain ${RULE_COUNT} distinct rules.`);
  for (const row of rows) {
    const names = [...row.check.matchAll(/\b(?:checks?|gates?)\s+((?:`[\w-]+`|[a-z]+(?:-[\w]+)+)(?:(?:,\s*|\s+and\s+)(?:`[\w-]+`|[a-z]+(?:-[\w]+)+))*)/gi)].flatMap(([, group]) => group.replace(/`/g, '').split(/,\s*|\s+and\s+/));
    advertised.set(row.id, names);
    for (const name of names) if (!(name in INTERFACE_CHECKS)) problems.push(`${row.id}: unregistered advertised check ${name}`);
  }
  for (const [name, id] of Object.entries(INTERFACE_CHECKS)) if (!advertised.get(id)?.includes(name)) problems.push(`${id}: must advertise ${name}`);
  for (const name of emitted) if (!(name in INTERFACE_CHECKS)) problems.push(`Unregistered emitted check ${name}`);
  return problems;
}
export function motionRetirementIssues(root = ROOT) {
  if (existsSync(join(root, LEGACY_MOTION_OWNER))) return [];
  const problems = [];
  for (const file of sourceFiles(root)) {
    const source = readFileSync(join(root, file), 'utf8');
    if (inspectSource(file, source)['bt-motion-legacy']) problems.push(`${file}: bt-motion-legacy remove the last consumer before deleting the frozen sheet`);
  }
  const entry = join(root, 'web/app/globals.css');
  if (existsSync(entry) && /@import\s+["'][^"']*\/motion\.css["']/.test(readFileSync(entry, 'utf8'))) problems.push('web/app/globals.css: bt-motion-legacy remove the retired stylesheet import');
  return problems;
}
/** A manifest may name three only while every source reference to it is the watch viewer's
 * lazy load (BT-UI-64, see lazyThree); one other reference fails the manifest with it. */
export function threeManifestIssues(manifest, root = ROOT) {
  const stray = sourceFiles(root).flatMap(file => threeReferences(file, readFileSync(join(root, file), 'utf8')).filter(reference => !reference.allowed).map(reference => `${file}:${reference.line}`));
  return stray.length ? [`${manifest}: bt-runtime-weight three (only a lazy import() inside ${LAZY_THREE_OWNER} may load it; also at ${stray.join(', ')})`] : [];
}
export async function run(args = process.argv.slice(2)) {
  if (args.some(arg => !['--report', '--strict'].includes(arg))) throw new Error('Use --report or --strict; the baseline is never regenerated.');
  const current = await measure();
  if (args.includes('--report')) { console.log(JSON.stringify(Object.fromEntries(Object.entries(current).filter(([, entry]) => Object.keys(entry.counts).length)), null, 2)); return 0; }
  const ledger = JSON.parse(readFileSync(join(ROOT, LEDGER), 'utf8'));
  // Before the first commit, main is the only permitted bootstrap source.
  const history = committedHistory() ?? await measureReference().then(initial => ({ initial, accepted: initial }));
  const ratchets = JSON.parse(readFileSync(join(ROOT, RATCHETS), 'utf8'));
  const failures = verifyMeasurements(current, ledger, history, args.includes('--strict'), ratchets.checks);
  failures.push(...ratchetIssues(ratchets, acceptedRatchets(ratchets)));
  failures.push(...oneSystemIssues(audit(), ratchets.oneSystem, acceptedOneSystem()));
  failures.push(...recordCeilingIssues(readRecorded(), await acceptedRecord()));
  failures.push(...componentDocsIssues());
  failures.push(...await spacingGateIssues());
  failures.push(...motionRetirementIssues(), ...legacyUiIssues(ROOT));
  failures.push(...rulebookIssues(readFileSync(join(ROOT, 'docs/frontend-rules.md'), 'utf8'), Object.values(current).flatMap(entry => Object.keys(entry.counts))));
  for (const file of ['web/package.json', 'packages/ui/package.json']) {
    const manifest = JSON.parse(readFileSync(join(ROOT, file), 'utf8'));
    for (const name of Object.keys(manifest.dependencies ?? {})) {
      if (name === 'three') { failures.push(...threeManifestIssues(file)); continue; }
      if (/^(?:chart\.js|gsap|material-symbols)$/.test(name)) failures.push(`${file}: bt-runtime-weight ${name}`);
    }
  }
  if (failures.length) { console.error(failures.join('\n')); return 1; }
  const ceilings = RATCHET_CHECKS.reduce((sum, check) => sum + Object.keys(ratchets.checks?.[check] ?? {}).length, 0);
  console.log(`Interface checks passed; ${Object.keys(ledger).length} unchanged files retain recorded debt and ${ceilings} files hold ratchet ceilings. New and changed files are clean.`);
  return 0;
}
// No top-level await: the spacing gate imports this module and is loaded during the run, so this
// module must finish loading first or the two wait on each other and the run never ends.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run().then(code => { process.exitCode = code; }, error => { console.error(error.message); process.exitCode = 1; });
}
