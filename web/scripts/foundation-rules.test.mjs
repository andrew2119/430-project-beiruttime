import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT, LEDGER, census, cssDeclarations, declaredLayers, hashSource, inspectSource, ledgerDebt, ledgerRegressions, measureReference, committedHistory } from './check-ui-rules.mjs';
import { CLEANUP_BASE, CLEANUP_FOUNDATION, CLEANUP_MAIN, LEGACY_UI_INVENTORY, cleanupBoundary, cleanupBoundaryHash, cleanupLedgerHashes, legacyUiIssues } from './check-foundation-boundary.mjs';
import { FOUNDATION_ENTRY } from './foundation-boundary.mjs';
import { splitOutside } from './token-cascade.mjs';
import { anchoredCopies, reviewedRecord } from './lint-design/anchors.mjs';
import { scratchHistory } from './lint-design/scratch-history.mjs';
import { surfacePointer, surfacePadding } from '../tests/helpers/component-cascade.mjs';

const layers = declaredLayers(readFileSync(join(ROOT,'web/styles/tokens.css'),'utf8'));
const git = (...args) => execFileSync('git', args, {cwd:ROOT, encoding:'utf8'});
// Every package the shared package may depend on, at its exact specifier; a change here is a reviewed change.
const UI_DEPENDENCIES = {
  '@number-flow/react':'^0.6.1', '@radix-ui/react-compose-refs':'^1.1.3', '@radix-ui/react-dialog':'^1.3.1',
  '@radix-ui/react-direction':'^1.2.0', '@radix-ui/react-dropdown-menu':'^2.2.1', '@radix-ui/react-focus-scope':'^1.1.12',
  '@radix-ui/react-popover':'^1.3.1', 'class-variance-authority':'^0.7.1', 'clsx':'2.1.1', 'lucide-react':'^1.68.0',
  'sonner':'^2.0.8', 'tailwind-merge':'3.5.0',
};
const UI_DEV_DEPENDENCIES = {'@types/react':'19.2.2'};
test('one exact canonical entry extends exports and the shared package depends on exactly its pinned set', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'packages/ui/package.json'), 'utf8'));
  const original = JSON.parse(git('show', 'main:packages/ui/package.json'));
  assert.deepEqual(manifest, {...original, exports:{...original.exports, './motion':'./src/motion-tokens.ts', './motion-easing':'./src/motion-easing.ts', './foundation':'./src/foundation/index.ts'}, dependencies:UI_DEPENDENCIES, devDependencies:UI_DEV_DEPENDENCIES});
  assert.deepEqual(inspectSource('web/features/review/control.tsx', `import {Button} from '${FOUNDATION_ENTRY}'; export default()=> <Button>Review</Button>;`), {});
  assert.ok(inspectSource('web/features/review/control.tsx', "import {Button} from '@beirut-time/ui/foundation/button';")['bt-control-detour']);
});

test('only exact HEAD consumers retain root controls; edits and copied paths use canonical controls', () => {
  const directory = mkdtempSync(join(ROOT, '.bt-foundation-probe-'));
  const write = (file, source) => {mkdirSync(dirname(join(directory,file)), {recursive:true}); writeFileSync(join(directory,file), source);};
  try {
    const file = 'web/shell/primitives.tsx', source = git('show', `HEAD:${file}`);
    write(file, source);
    assert.equal(census(directory)[file].counts['bt-control-detour'] ?? 0, 0);
    write(file, source + '\n/* changed */');
    assert.ok(census(directory)[file].counts['bt-control-detour']);
    write('web/features/review/primitives.tsx', source);
    assert.ok(census(directory)['web/features/review/primitives.tsx'].counts['bt-control-detour']);
    write(file, source.replace("'@beirut-time/ui'", "'@beirut-time/ui/foundation'"));
    assert.equal(census(directory)[file].counts['bt-control-detour'] ?? 0, 0);
  } finally {rmSync(directory, {recursive:true, force:true});}
});

// Sources released from the frozen list to their owners; each leaves it for good.
const RELEASED = ['web/styles/auth.css', 'web/styles/foundation.css', 'packages/ui/src/index.tsx', 'web/styles/base.css', 'web/styles/controls.css', 'web/styles/ar.css', 'web/styles/faces.css', 'web/styles/mobile.css', 'web/styles/motion.css', 'web/styles/page-header.css', 'web/styles/patterns.css', 'web/styles/settings.css', 'web/styles/shell.css', 'web/styles/ui.css', 'packages/ui/src/animated-list.tsx', 'packages/ui/src/badge.tsx', 'packages/ui/src/button.tsx', 'packages/ui/src/card.tsx', 'packages/ui/src/checkbox.tsx', 'packages/ui/src/dialog.tsx', 'packages/ui/src/direction-provider.tsx', 'packages/ui/src/dropdown-menu.tsx', 'packages/ui/src/filter-chips.tsx', 'packages/ui/src/image-frame.tsx', 'packages/ui/src/input.tsx', 'packages/ui/src/patterns.tsx', 'packages/ui/src/radio.tsx', 'packages/ui/src/popover.tsx', 'packages/ui/src/scroll-box.tsx', 'packages/ui/src/scroll-region.tsx', 'packages/ui/src/sheet.tsx', 'packages/ui/src/toaster.tsx'];
// Sources deleted outright; each leaves the list together with its file.
const REMOVED = ['web/styles/sidebar.css', 'web/styles/tabs.css', 'packages/ui/src/header-tabs.tsx', 'packages/ui/src/segmented.tsx', 'packages/ui/src/segmented-thumb.tsx'];
const GONE = [...RELEASED, ...REMOVED];
// The legacy sources main changed after the cleanup; the reviewed re-record holds each at main's bytes.
const RE_RECORDED = ['packages/ui/src/index.tsx', 'web/styles/settings.css', 'web/styles/tabs.css'];
const LEGACY_FOLDERS = ['packages/ui/src', 'web/styles', 'web/shell/primitives.tsx'];
const treeAt = commit => git('ls-tree', '-r', '--name-only', commit, '--', ...LEGACY_FOLDERS).trim().split('\n');
test('legacy components and styles keep exact reviewed bytes across the single main cleanup', () => {
  const inventory = JSON.parse(readFileSync(join(ROOT, LEGACY_UI_INVENTORY), 'utf8'));
  // Legacy means a source main already held before the foundation began; canonical sources added since are not frozen.
  const legacy = new Set(treeAt(CLEANUP_BASE));
  const paths = treeAt('main').filter(file => legacy.has(file) && !['packages/ui/src/motion-tokens.ts','web/styles/tokens.css',...GONE].includes(file));
  assert.deepEqual(Object.keys(inventory), paths);
  for (const file of paths) {
    assert.equal(inventory[file], hashSource(readFileSync(join(ROOT, file), 'utf8')), file);
  }
  const original = JSON.parse(git('show',`${CLEANUP_FOUNDATION}:${LEGACY_UI_INVENTORY}`));
  assert.deepEqual(Object.keys(inventory),Object.keys(original).filter(file => !GONE.includes(file)));
  const reviewed = reviewedRecord(ROOT, LEGACY_UI_INVENTORY);
  assert.ok(reviewed, 'the legacy inventory is its reviewed re-record or a later copy of it');
  const before = JSON.parse(git('show', `${reviewed.commit ? `${reviewed.commit}^` : 'HEAD'}:${LEGACY_UI_INVENTORY}`));
  const rebound = Object.keys(before).filter(file=>original[file] !== before[file]);
  assert.equal(rebound.length,28);
  for (const file of rebound) {
    assert.equal(hashSource(git('show',`${CLEANUP_FOUNDATION}:${file}`)),original[file]);
    assert.equal(git('show',`${CLEANUP_FOUNDATION}:${file}`),git('show',`${CLEANUP_BASE}:${file}`));
    assert.equal(before[file],cleanupBoundaryHash(file,original[file]));
    if (!RE_RECORDED.includes(file) && !GONE.includes(file)) assert.equal(readFileSync(join(ROOT,file),'utf8'),git('show',`${CLEANUP_MAIN}:${file}`));
  }
  assert.deepEqual(Object.keys(reviewed.data).filter(file => reviewed.data[file] !== before[file]), RE_RECORDED);
  for (const file of RE_RECORDED.filter(file => !GONE.includes(file))) assert.equal(reviewed.data[file], hashSource(readFileSync(join(ROOT,file),'utf8')), file);
  assert.deepEqual(legacyUiIssues(ROOT), []);
  const directory = mkdtempSync(join(ROOT, '.bt-foundation-probe-'));
  try {
    mkdirSync(join(directory,'web/tests'), {recursive:true});
    writeFileSync(join(directory,LEGACY_UI_INVENTORY), JSON.stringify({'packages/ui/src/switch.tsx':inventory['packages/ui/src/switch.tsx']}));
    mkdirSync(join(directory,'packages/ui/src'), {recursive:true});
    const file = join(directory,'packages/ui/src/switch.tsx');
    writeFileSync(file, git('show','main:packages/ui/src/switch.tsx'));
    assert.deepEqual(legacyUiIssues(directory), []);
    writeFileSync(file, readFileSync(file,'utf8') + '\n/* changed */');
    assert.ok(legacyUiIssues(directory).some(line => line.includes('frozen compatibility')));
    writeFileSync(join(directory,LEGACY_UI_INVENTORY),JSON.stringify({'packages/ui/src/switch.tsx':hashSource(readFileSync(file,'utf8'))}));
    assert.ok(legacyUiIssues(directory).some(line=>line.includes('inventory cannot grow or be rehashed')));
    const migrated = 'packages/ui/src/auth-card.tsx', pair = cleanupBoundary(migrated);
    writeFileSync(join(directory,LEGACY_UI_INVENTORY),JSON.stringify({[migrated]:pair.after}));
    const actual = join(directory,migrated);writeFileSync(actual,git('show',`${CLEANUP_MAIN}:${migrated}`));
    assert.deepEqual(legacyUiIssues(directory),[]);
    writeFileSync(actual,readFileSync(actual,'utf8')+'\n/* later edit */');
    assert.ok(legacyUiIssues(directory).some(line=>line.includes('frozen compatibility')));
  } finally {rmSync(directory,{recursive:true,force:true});}
});

test('a source released from the frozen list may change and can never be listed again', () => {
  const inventory = JSON.parse(readFileSync(join(ROOT, LEGACY_UI_INVENTORY), 'utf8'));
  const directory = mkdtempSync(join(ROOT, '.bt-foundation-probe-'));
  try {
    mkdirSync(join(directory,'web/tests'), {recursive:true});
    for (const file of RELEASED) {
      mkdirSync(dirname(join(directory,file)), {recursive:true});
      assert.ok(!(file in inventory), file);
      const changed = `${git('show',`main:${file}`)}\n/* owned again */\n`;
      mkdirSync(dirname(join(directory,file)), {recursive:true});
      writeFileSync(join(directory,file), changed);
      writeFileSync(join(directory,LEGACY_UI_INVENTORY), JSON.stringify(inventory));
      assert.deepEqual(legacyUiIssues(directory).filter(line => line.startsWith(`${file}:`)), []);
      writeFileSync(join(directory,LEGACY_UI_INVENTORY), JSON.stringify({...inventory, [file]:hashSource(changed)}));
      assert.ok(legacyUiIssues(directory).includes(`${file}: bt-control-detour frozen inventory cannot grow or be rehashed`), file);
    }
  } finally {rmSync(directory,{recursive:true,force:true});}
});

test('a rehashed or added entry committed to the frozen list is caught against its anchored copies', t => {
  const { root, git: scratchGit, commit, branch } = scratchHistory(t);
  const file = 'packages/ui/src/review.tsx', other = 'packages/ui/src/other.tsx', added = 'packages/ui/src/added.tsx';
  const source = 'export const Review = 1;\n', changed = 'export const Review = 2;\n', otherSource = 'export const Other = 1;\n';
  const record = {[file]:hashSource(source), [other]:hashSource(otherSource)};
  const caught = entry => `${entry}: bt-control-detour frozen inventory cannot grow or be rehashed`;
  commit({[file]:source, [other]:otherSource, [LEGACY_UI_INVENTORY]:record}, 'first record');
  assert.deepEqual(legacyUiIssues(root), []);
  branch('review');
  commit({[file]:changed, [LEGACY_UI_INVENTORY]:{...record, [file]:hashSource(changed)}}, 'rehash on a branch');
  assert.deepEqual(legacyUiIssues(root), [caught(file)]);
  commit({[file]:source, [added]:'export const Added = 1;\n', [LEGACY_UI_INVENTORY]:{...record, [added]:hashSource('export const Added = 1;\n')}}, 'grow on a branch');
  assert.deepEqual(legacyUiIssues(root), [caught(added)]);
  scratchGit('switch', '-q', '-c', 'release', 'main');
  commit({[other]:'export const Other = 2;\n', [LEGACY_UI_INVENTORY]:{[file]:record[file]}}, 'release an entry');
  assert.deepEqual(legacyUiIssues(root), []);
  scratchGit('switch', '-q', 'main');
  commit({[file]:changed, [LEGACY_UI_INVENTORY]:{...record, [file]:hashSource(changed)}}, 'rehash on main after the first record');
  assert.deepEqual(legacyUiIssues(root), [caught(file)]);
});

test('the reviewed inventory re-record stands for every copy taken before it, and no other bytes do', t => {
  const reviewed = reviewedRecord(ROOT, LEGACY_UI_INVENTORY);
  assert.ok(reviewed, 'the legacy inventory is its reviewed re-record or a later copy of it');
  const [file] = RE_RECORDED, prior = {...reviewed.data, [file]:hashSource('export const Prior = 1;\n')};
  const copies = root => anchoredCopies(root, LEGACY_UI_INVENTORY).copies.map(copy => copy.data);
  const { root, git, commit, branch } = scratchHistory(t);
  commit({[LEGACY_UI_INVENTORY]:prior}, 'first record');
  branch('older');
  git('switch', '-q', '-c', 'review', 'main');
  assert.deepEqual(copies(root), [prior]);
  commit({[LEGACY_UI_INVENTORY]:reviewed.text}, 'reviewed re-record');
  // The first copy, which is also where HEAD left main, is read as the re-record; HEAD holds it.
  assert.deepEqual(copies(root), [reviewed.data, reviewed.data]);
  const rehashed = {...reviewed.data, [file]:hashSource('export const Later = 1;\n')};
  commit({[LEGACY_UI_INVENTORY]:rehashed}, 'rehash after the re-record');
  assert.deepEqual(copies(root), [reviewed.data, rehashed]);
  // A branch cut before the re-record that writes other bytes finds no reviewed record at all.
  git('switch', '-q', 'older');
  commit({[LEGACY_UI_INVENTORY]:rehashed}, 'forged record');
  assert.equal(reviewedRecord(root, LEGACY_UI_INVENTORY), null);
  assert.deepEqual(copies(root), [prior, rehashed]);
});

test('canonical and legacy State both announce errors, and the legacy gap leaves the ledger for good', async () => {
  const canonical = 'packages/ui/src/foundation/state.tsx';
  assert.ok(existsSync(join(ROOT,canonical)));
  assert.deepEqual(inspectSource(canonical, readFileSync(join(ROOT,canonical),'utf8')), {});
  assert.equal(inspectSource('packages/ui/src/index.tsx', readFileSync(join(ROOT,'packages/ui/src/index.tsx'),'utf8'))['bt-state-alert-gap'], undefined);
  const ledger = JSON.parse(readFileSync(join(ROOT,LEDGER),'utf8'));
  const {initial, first} = committedHistory(ROOT), reviewed = reviewedRecord(ROOT,LEDGER);
  // The reviewed re-record states main's debt exactly as main held it; the ledger may only lower it from there.
  assert.ok(reviewed, 'the ledger is its reviewed re-record or a later copy of it');
  assert.deepEqual(initial,reviewed.data);
  assert.deepEqual(ledgerDebt(await measureReference(reviewed.commit ?? 'main')),cleanupLedgerHashes(initial));
  assert.deepEqual(ledgerRegressions(ledger,initial),[]);
  assert.ok(first['web/app/layout.tsx'] && !ledger['web/app/layout.tsx'], 'the retired root stays retired');
  assert.equal(ledger['packages/ui/src/index.tsx'], undefined, 'the repaired legacy State carries no recorded debt');
});


test('only the two canonical modal hosts receive viewport coverage permission', () => {
  const file = 'web/styles/bt-components.css';
  for (const host of ['.bt-surface-stage','.bt-surface-shade']) {
    const source = `@layer components { :where(${host}) {position:fixed;inset:0;z-index:var(--bt-layer-window);} }`;
    assert.deepEqual(inspectSource(file,source,{layers}),{});
    assert.ok(inspectSource('web/styles/private-surface.css',source,{layers})['bt-modal-detour']);
    for (const changed of [source.replace(host,host+', .bt-private'),source.replace(host,'.bt-private'),source.replace('@layer components','@layer private'),source.replace(`:where(${host})`,`.wrapper :where(${host})`)]) assert.ok(inspectSource(file,changed,{layers})['bt-modal-detour']);
  }
});

test('canonical component hosts are zero-specificity and only the motion owner defines motion', () => {
  const zeroHost = selector => {
    if (!selector.startsWith(':where(')) return false;
    let depth = 1, at = 7;
    for (;at<selector.length && depth;at++) {if (selector[at] === '(') depth++;if (selector[at] === ')') depth--;}
    return depth === 0 && /^(?:::before|::after)?$/.test(selector.slice(at));
  };
  for (const file of ['web/styles/bt-components.css','web/styles/bt-component-board.css']) {
    const source = readFileSync(join(ROOT,file),'utf8');assert.deepEqual(inspectSource(file,source,{layers}),{});
    const entries = cssDeclarations(source);
    for (const entry of entries.filter(entry=>entry.context.includes('@layer components'))) for (const branch of splitOutside(entry.context.at(-1),/,/)) assert.ok(zeroHost(branch),branch);
    assert.ok(entries.every(entry=>!entry.prop.startsWith('animation') && !entry.prop.startsWith('transition')),file);
  }
});

test('canonical number formatting has one explicit digit owner and no implicit consumers', () => {
  const paths = Object.keys(census()).filter(file=>file.startsWith('packages/ui/src/foundation/') || file.startsWith('web/internal/components/'));
  for (const file of paths.filter(file=>/\.tsx?$/.test(file))) {
    const source = readFileSync(join(ROOT,file),'utf8');
    assert.ok(!/\.toLocale(?:String|DateString|TimeString)\s*\(/.test(source),file);
    if (file !== 'packages/ui/src/foundation/numbers.ts') assert.ok(!/new\s+Intl\.(?:NumberFormat|DateTimeFormat)\s*\(/.test(source),file);
  }
  const source = readFileSync(join(ROOT,'packages/ui/src/foundation/numbers.ts'),'utf8');
  assert.equal((source.match(/new Intl.NumberFormat/g) ?? []).length,1);
  assert.ok(source.includes("{...options,numberingSystem:locale === 'ar' ? 'arab' : 'latn'}"));
});


test('canonical typography outranks real element resets without raising host specificity', () => {
  const preflight = readFileSync(join(ROOT,'web/node_modules/tailwindcss/preflight.css'),'utf8');
  assert.ok(/h1,[\s\S]*?font-size:\s*inherit/.test(preflight));
  const source = readFileSync(join(ROOT,'web/styles/typography.css'),'utf8');
  const entries = cssDeclarations(source);
  assert.ok(entries.filter(entry=>entry.prop === 'font-size' || entry.prop === 'font-weight').every(entry=>entry.context.includes('@layer components')));
  assert.ok(entries.some(entry=>entry.context.at(-1) === ':where(.bt-heading)' && entry.prop === 'font-size' && entry.value === 'var(--bt-text-heading)'));
  assert.ok(entries.every(entry=>entry.context.at(-1).startsWith(':where(')));
});


test('actual imported motion and component sheets leave closed shade/panel nonblocking', () => {
  for (const classes of [['bt-shade','bt-surface-shade'],['bt-window','bt-surface-panel']]) {
    assert.equal(surfacePointer(classes,'open'), 'auto');
    assert.equal(surfacePointer(classes,'closed'), 'none');
  }
});

test('all sheet forms preserve physical horizontal safe insets after responsive shorthand in both directions', () => {
  for (const form of ['bottom','end','responsive','phone']) for (const width of [390,1200]) for (const dir of ['ltr','rtl']) for (const insets of [{left:0,right:0},{left:47,right:9},{left:9,right:47}]) {
    const classes = ['bt-surface-panel',form === 'phone' ? 'bt-window' : `bt-sheet-${form}`];
    const attached = form !== 'phone' || width <= 850;
    const padding = attached ? surfacePadding(classes,form,width,dir,insets) : surfacePadding(['bt-surface-stage'],form,width,dir,insets);
    assert.ok(padding.left >= insets.left,`${form}/${width}/${dir}: left ${padding.left}`);
    assert.ok(padding.right >= insets.right,`${form}/${width}/${dir}: right ${padding.right}`);
    assert.ok(padding.left >= 16 && padding.right >= 16);
  }
});
