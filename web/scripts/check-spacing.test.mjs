import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT, sourceFiles } from './check-ui-rules.mjs';
import { LIBRARY_SPACING, SPACING_LEDGER, acceptedSpacing, cleanSpacingValue, measureSpacing, run, spacingIssues, spacingProperties, spacingRegressions, spacingSourcesAt } from './check-spacing.mjs';
import { scratchHistory } from './lint-design/scratch-history.mjs';

const ONE = '.a { margin: 12px; }\n';
const TWO = '.a { margin: 12px; padding: 4px; }\n';
const CLEAN = '.a { margin: var(--bt-space-3); }\n';
const STYLE = 'web/styles/a.css';

/** The gate's exit code, with its messages kept out of the test output. */
function gate(t, root) {
  const said = [];
  t.mock.method(console, 'error', line => said.push(line));
  t.mock.method(console, 'log', () => {});
  const code = run([], root);
  t.mock.restoreAll();
  return { code, said: said.join('\n') };
}

test('scale references, zero, keywords, percentages and safe-area insets read as the scale', () => {
  for (const value of ['0', '0px', 'auto', '0 auto', 'inherit', '50%', 'var(--bt-space-4)', 'var(--ds-gap-content)', 'var(--bt-pad-card-block) var(--bt-pad-card-inline)',
    'calc(var(--bt-space-2) * -1)', 'calc(var(--bt-space-2) - var(--bt-border-width))', 'max(var(--bt-space-4), env(safe-area-inset-left))',
    'calc(var(--bt-space-4) + env(safe-area-inset-bottom, 0px))', 'var(--bt-space-3, var(--bt-space-2))']) assert.ok(cleanSpacingValue(value), value);
});

test('literal lengths, literal fallbacks and properties off the scale are findings', () => {
  for (const value of ['12px', '0.75rem', '1.5em', '10px auto', '-4px', 'calc(var(--bt-space-2) + 1px)', 'var(--bt-space-3, 12px)', 'var(--unknown)',
    'var(--bt-title-line)', 'env(safe-area-inset-bottom, 8px)', 'env(keyboard-inset-height)', '2vh', 'max(var(--bt-space-4), 3vw)']) assert.ok(!cleanSpacingValue(value), value);
});

test('a custom property is on the scale only when every declaration of it is', () => {
  const clean = spacingProperties({
    'a.css': ':root { --room: var(--bt-space-4); --wide: var(--room); --loose: 10px; --twice: var(--bt-space-2); --ring-a: var(--ring-b); --ring-b: var(--ring-a); }',
    'b.css': '.host { --twice: 6px; --zero: 0px; }',
    'c.tsx': 'const style = {"--room": "9px"};',
  });
  assert.equal(clean('--room'), true);
  assert.equal(clean('--wide'), true);
  assert.equal(clean('--zero'), true);
  assert.equal(clean('--loose'), false);
  assert.equal(clean('--twice'), false);
  assert.equal(clean('--ring-a'), false);
  assert.equal(clean('--missing'), false);
});

test('stylesheets count each off-scale margin, padding and gap with its line', () => {
  const source = '.card {\n  padding: var(--bt-space-4);\n  margin-block-start: 12px;\n  gap: 0.5rem 4px;\n  width: 10px;\n  --own: 3px;\n  scroll-padding-block: 8px;\n}\n@media (max-width: 850px) { .card { padding-inline: var(--own); row-gap: var(--bt-gap-content); } }';
  assert.deepEqual(spacingIssues('web/styles/card.css', source), [
    { line: 3, value: 'margin-block-start: 12px' },
    { line: 4, value: 'gap: 0.5rem 4px' },
    { line: 9, value: 'padding-inline: var(--own)' },
  ]);
  assert.deepEqual(spacingIssues('web/styles/card.css', source, name => name === '--own').map(issue => issue.line), [3, 4]);
});

test('components count arbitrary spacing classes and literal inline spacing', () => {
  const source = [
    '<div className="p-3 gap-x-2 md:-mt-1 p-[12px] mt-[var(--bt-space-2)] -mx-(--bt-gap-content) gap-[calc(1rem_+_2px)] w-[12px] px-(--loose)" />',
    '<div style={{padding: 8, margin: 0, gap: "var(--bt-space-2)", paddingInline: `${offset}px`, columnGap: "4px", width: 12}} />',
  ].join('\n');
  assert.deepEqual(spacingIssues('web/features/card.tsx', source), [
    { line: 1, value: 'p-[12px]' },
    { line: 1, value: 'gap-[calc(1rem_+_2px)]' },
    { line: 1, value: 'px-(--loose)' },
    { line: 2, value: 'padding: 8' },
    { line: 2, value: 'paddingInline: `${offset}px`' },
    { line: 2, value: 'columnGap: "4px"' },
  ]);
});

test('the record may only fall, must fall with the count and may not outgrow its accepted ceiling', () => {
  assert.deepEqual(spacingRegressions({ 'a.css': 2 }, { 'a.css': 2 }, { 'a.css': 2 }), []);
  assert.deepEqual(spacingRegressions({ 'a.css': 3 }, { 'a.css': 2 }), ['a.css: bt-spacing-token 3 > 2']);
  assert.deepEqual(spacingRegressions({ 'new.css': 1 }, {}), ['new.css: bt-spacing-token 1 > 0']);
  assert.deepEqual(spacingRegressions({ 'a.css': 1 }, { 'a.css': 2 }), ['a.css: lower the recorded bt-spacing-token count to 1']);
  assert.deepEqual(spacingRegressions({}, { 'gone.css': 1 }), ['gone.css: lower the recorded bt-spacing-token count to 0']);
  assert.deepEqual(spacingRegressions({ 'a.css': 3 }, { 'a.css': 3 }, { 'a.css': 2 }), ['a.css: bt-spacing-token record cannot grow or return']);
  assert.deepEqual(spacingRegressions({ 'b.css': 1 }, { 'b.css': 1 }, {}), ['b.css: bt-spacing-token record cannot grow or return']);
  assert.deepEqual(spacingRegressions({}, { 'a.css': 0 }), ['a.css: bt-spacing-token record must be a positive whole count']);
});

test('the repository spacing matches its record exactly', () => {
  const ledger = JSON.parse(readFileSync(join(ROOT, SPACING_LEDGER), 'utf8'));
  assert.deepEqual(spacingRegressions(measureSpacing(ROOT), ledger), []);
  assert.deepEqual(Object.keys(ledger), Object.keys(ledger).sort());
  assert.ok(!('web/styles/typography.css' in ledger) && !('web/styles/base.css' in ledger));
});

test('a record raised in a commit on a branch stays held to the anchored ceiling', t => {
  const repo = scratchHistory(t);
  repo.commit({ [STYLE]: ONE, [SPACING_LEDGER]: { [STYLE]: 1 } });
  repo.branch('raise');
  repo.commit({ [STYLE]: TWO, [SPACING_LEDGER]: { [STYLE]: 2 } });
  assert.deepEqual(acceptedSpacing(repo.root), { [STYLE]: 1 });
  assert.deepEqual(gate(t, repo.root), { code: 1, said: `${STYLE}: bt-spacing-token record cannot grow or return` });
});

test('a record raised on main after the record was first added stays held to the first copy', t => {
  const repo = scratchHistory(t);
  repo.commit({ [STYLE]: ONE, [SPACING_LEDGER]: { [STYLE]: 1 } });
  repo.branch('raise');
  repo.commit({ [STYLE]: TWO, [SPACING_LEDGER]: { [STYLE]: 2 } });
  repo.git('switch', '-q', 'main');
  repo.git('merge', '-q', '--no-edit', 'raise');
  repo.branch('later');
  assert.deepEqual(acceptedSpacing(repo.root), { [STYLE]: 1 });
  assert.equal(gate(t, repo.root).code, 1);
});

test('a record new on a branch starts at the spacing main already had, never at what the branch adds', t => {
  const repo = scratchHistory(t);
  repo.commit({ [STYLE]: ONE });
  repo.branch('record');
  repo.commit({ [STYLE]: TWO, [SPACING_LEDGER]: { [STYLE]: 2 } });
  assert.deepEqual(acceptedSpacing(repo.root), { [STYLE]: 1 });
  assert.equal(gate(t, repo.root).code, 1);
  repo.commit({ [STYLE]: ONE, [SPACING_LEDGER]: { [STYLE]: 1 } });
  assert.deepEqual(gate(t, repo.root), { code: 0, said: '' });
  repo.commit({ 'web/styles/b.css': ONE, [SPACING_LEDGER]: { [STYLE]: 1, 'web/styles/b.css': 1 } });
  assert.deepEqual(gate(t, repo.root), { code: 1, said: 'web/styles/b.css: bt-spacing-token record cannot grow or return' });
});

test('a record lowered or cleared on a branch passes', t => {
  const repo = scratchHistory(t);
  repo.commit({ [STYLE]: TWO, 'web/styles/b.css': ONE, [SPACING_LEDGER]: { [STYLE]: 2, 'web/styles/b.css': 1 } });
  repo.branch('lower');
  repo.commit({ [STYLE]: ONE, 'web/styles/b.css': CLEAN, [SPACING_LEDGER]: { [STYLE]: 1 } });
  assert.deepEqual(gate(t, repo.root), { code: 0, said: '' });
});

test('the ceiling fails closed when main is not here or a copy of the record is broken', t => {
  const lost = scratchHistory(t, 'trunk');
  lost.commit({ [STYLE]: ONE, [SPACING_LEDGER]: { [STYLE]: 1 } });
  assert.throws(() => run([], lost.root), /read from main: fetch main with its history/);
  const broken = scratchHistory(t);
  broken.commit({ [STYLE]: ONE, [SPACING_LEDGER]: '{ not json' });
  broken.branch('fix');
  broken.commit({ [SPACING_LEDGER]: { [STYLE]: 1 } });
  assert.throws(() => acceptedSpacing(broken.root), /is not valid JSON/);
  const list = scratchHistory(t);
  list.commit({ [STYLE]: ONE, [SPACING_LEDGER]: [1] });
  assert.throws(() => acceptedSpacing(list.root), /is not a record of counts by file/);
});

test('main is measured from the same files the working tree check reads', t => {
  const repo = scratchHistory(t);
  const files = ['web/styles/a.css', 'web/app/page.tsx', 'web/lib/util.ts', 'web/next-env.d.ts', 'web/lib/util.test.ts', 'web/tests/a.css', 'web/scripts/b.mjs',
    'web/public/c.css', 'web/vitest.config.ts', 'web/lib/x.generated.ts', 'web/README.md', 'packages/ui/src/button.tsx', 'packages/ui/src/button.spec.tsx', 'packages/ui/package.json', 'docs/a.css'];
  repo.commit(Object.fromEntries(files.map(file => [file, ONE])));
  assert.deepEqual(Object.keys(spacingSourcesAt(repo.root, 'HEAD')), sourceFiles(repo.root));
  assert.deepEqual(sourceFiles(repo.root), ['packages/ui/src/button.tsx', 'web/app/page.tsx', 'web/lib/util.ts', 'web/styles/a.css']);
});

test('the repository record stays within the ceiling its anchors and main allow', () => {
  const ledger = JSON.parse(readFileSync(join(ROOT, SPACING_LEDGER), 'utf8'));
  assert.deepEqual(spacingRegressions(measureSpacing(ROOT), ledger, acceptedSpacing(ROOT)), []);
});

test('only the number library mask padding, exactly, in its one host, is spared', () => {
  const [{ file, prop, value }] = LIBRARY_SPACING;
  assert.equal(LIBRARY_SPACING.length, 1);
  const host = body => `@layer components { :where(.bt-number-flow-run) { ${body} } }`;
  assert.deepEqual(spacingIssues(file, host(`${prop}: ${value};`)), []);
  for (const body of [
    `${prop}: ${value.replace('0.25em', '0.3em')};`,
    `${prop}: ${value.replace('1px', '2px')};`,
    `padding-inline: ${value};`,
    'padding-block: 3px;',
    'margin: 0.625rem;',
  ]) assert.equal(spacingIssues(file, host(body)).length, 1, body);
  assert.equal(spacingIssues('web/styles/bt-shell.css', host(`${prop}: ${value};`)).length, 1);
});
