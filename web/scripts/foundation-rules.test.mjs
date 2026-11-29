import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import ts from 'typescript';
import { ROOT, LEDGER, census, cssDeclarations, declaredLayers, hashSource, inspectSource, measureReference, committedHistory } from './check-ui-rules.mjs';
import { CLEANUP_BASE, CLEANUP_FOUNDATION, CLEANUP_MAIN, LEGACY_UI_INVENTORY, cleanupBoundary, cleanupBoundaryHash, cleanupLedgerHashes, legacyUiIssues } from './check-foundation-boundary.mjs';
import { FOUNDATION_ENTRY } from './foundation-boundary.mjs';
import { splitOutside } from './token-cascade.mjs';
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
    const file = 'web/shell/toaster.tsx', source = git('show', `HEAD:${file}`);
    write(file, source);
    assert.equal(census(directory)[file].counts['bt-control-detour'] ?? 0, 0);
    write(file, source + '\n/* changed */');
    assert.ok(census(directory)[file].counts['bt-control-detour']);
    write('web/features/review/toaster.tsx', source);
    assert.ok(census(directory)['web/features/review/toaster.tsx'].counts['bt-control-detour']);
    write(file, source.replace("'@beirut-time/ui'", "'@beirut-time/ui/foundation'"));
    assert.equal(census(directory)[file].counts['bt-control-detour'] ?? 0, 0);
  } finally {rmSync(directory, {recursive:true, force:true});}
});

// Sources released from the frozen list to their owners; each leaves it for good.
const RELEASED = ['packages/ui/src/header-tabs.tsx', 'web/styles/base.css', 'web/styles/page-header.css', 'web/styles/sticky.css', 'web/styles/tabs.css'];
test('legacy components and styles keep exact reviewed bytes across the single main cleanup', () => {
  const inventory = JSON.parse(readFileSync(join(ROOT, LEGACY_UI_INVENTORY), 'utf8'));
  const paths = git('ls-tree', '-r', '--name-only', 'main', '--', 'packages/ui/src', 'web/styles', 'web/shell/primitives.tsx').trim().split('\n').filter(file => !['packages/ui/src/motion-tokens.ts','web/styles/tokens.css',...RELEASED].includes(file));
  assert.deepEqual(Object.keys(inventory), paths);
  for (const file of paths) {
    if (file === 'packages/ui/src/image-frame.tsx') {
      assert.equal(inventory[file], '436fa430e6b56883220208de2a0eee1476588f08859eda84aa12e378d5d8d40d');
      const compile = source => ts.transpileModule(source, {compilerOptions:{target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.ESNext, jsx:ts.JsxEmit.ReactJSX, removeComments:true}}).outputText;
      assert.equal(compile(readFileSync(join(ROOT,file),'utf8')), compile(git('show', `main:${file}`)));
    } else assert.equal(inventory[file], hashSource(git('show', `main:${file}`)), file);
  }
  const original = JSON.parse(git('show',`${CLEANUP_FOUNDATION}:${LEGACY_UI_INVENTORY}`));
  assert.deepEqual(Object.keys(inventory),Object.keys(original).filter(file => !RELEASED.includes(file)));
  const rebound = Object.keys(inventory).filter(file=>original[file] !== inventory[file]);
  assert.equal(rebound.length,24);
  for (const file of rebound) {
    assert.equal(hashSource(git('show',`${CLEANUP_FOUNDATION}:${file}`)),original[file]);
    assert.equal(git('show',`${CLEANUP_FOUNDATION}:${file}`),git('show',`${CLEANUP_BASE}:${file}`));
    assert.equal(inventory[file],cleanupBoundaryHash(file,original[file]));
    assert.equal(readFileSync(join(ROOT,file),'utf8'),git('show',`${CLEANUP_MAIN}:${file}`));
  }
  assert.deepEqual(legacyUiIssues(ROOT), []);
  const directory = mkdtempSync(join(ROOT, '.bt-foundation-probe-'));
  try {
    mkdirSync(join(directory,'web/tests'), {recursive:true});
    writeFileSync(join(directory,LEGACY_UI_INVENTORY), JSON.stringify({'packages/ui/src/button.tsx':inventory['packages/ui/src/button.tsx']}));
    mkdirSync(join(directory,'packages/ui/src'), {recursive:true});
    const file = join(directory,'packages/ui/src/button.tsx');
    writeFileSync(file, git('show','main:packages/ui/src/button.tsx'));
    assert.deepEqual(legacyUiIssues(directory), []);
    writeFileSync(file, readFileSync(file,'utf8') + '\n/* changed */');
    assert.ok(legacyUiIssues(directory).some(line => line.includes('frozen compatibility')));
    writeFileSync(join(directory,LEGACY_UI_INVENTORY),JSON.stringify({'packages/ui/src/button.tsx':hashSource(readFileSync(file,'utf8'))}));
    assert.ok(legacyUiIssues(directory).some(line=>line.includes('inventory cannot grow or be rehashed')));
    const migrated = 'packages/ui/src/animated-list.tsx', pair = cleanupBoundary(migrated);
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

test('canonical State announces errors without pretending the unchanged legacy gap is repaired', async () => {
  const canonical = 'packages/ui/src/foundation/state.tsx';
  assert.ok(existsSync(join(ROOT,canonical)));
  assert.deepEqual(inspectSource(canonical, readFileSync(join(ROOT,canonical),'utf8')), {});
  assert.equal(inspectSource('packages/ui/src/index.tsx', git('show','main:packages/ui/src/index.tsx'), {legacyMotionAllowed:true})['bt-state-alert-gap'], 1);
  const ledger = JSON.parse(readFileSync(join(ROOT,LEDGER),'utf8'));
  assert.equal(Object.keys(ledger).length,91);
  assert.equal(Object.values(ledger).flatMap(entry => Object.values(entry.counts)).reduce((a,b)=>a+b,0),321);
  const {initial} = committedHistory(ROOT);
  assert.deepEqual(await measureReference(),cleanupLedgerHashes(initial));
  const retiredRoot = cleanupLedgerHashes(initial);delete retiredRoot['web/app/layout.tsx'];assert.deepEqual(ledger,retiredRoot);
  assert.equal(ledger['packages/ui/src/index.tsx'].counts['bt-state-alert-gap'],1);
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
