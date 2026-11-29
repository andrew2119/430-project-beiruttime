import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FOLDER, PACKAGE, RATCHETS, SECTIONS, WRITE_HINT, acceptedUndocumented, checkTree, componentDocsIssues, docProblems, parseDoc, propsSection, publicModules } from './component-docs.mjs';
import { scratchHistory } from './lint-design/scratch-history.mjs';

// The real checker runs on a small made-up foundation folder (the probe below) and once on the real one.

const PROBE_PATH = `${FOLDER}/zz-probe.tsx`;
const DOC_PATH = `${FOLDER}/zz-probe.md`;

const PROBE = [
  '"use client";',
  '',
  'export interface ZzProbeProps {',
  '  /** The words on the chip. */',
  '  label: string;',
  '  tone?: "calm" | "loud";',
  '  onPress?: (label: string) => void;',
  '}',
  '',
  'export function ZzProbe({ label, tone = "calm", onPress }: ZzProbeProps) {',
  '  return <button type="button" data-tone={tone} onClick={() => onPress?.(label)}>{label}</button>;',
  '}',
  '',
  'export const ZZ_LIMIT = 3;',
  'export function useZzProbe(start: number): number {',
  '  return start + ZZ_LIMIT;',
  '}',
  '',
  'export const zzInside = "kept inside the folder";',
].join('\n');

const INDEX = [
  "export { ZzProbe, ZZ_LIMIT, useZzProbe } from './zz-probe';",
  "export type { ZzProbeProps } from './zz-probe';",
  '',
].join('\n');

const EXAMPLE = [
  `import { ZzProbe } from '${PACKAGE}';`,
  '',
  'export function Greeting({ name }: { name: string }) {',
  '  return <ZzProbe label={`Hello ${name}`} tone="loud" />;',
  '}',
].join('\n');

/** A complete, valid usage doc for the probe; `swap` rewrites one part of it. */
function probeDoc(props, swap = text => text) {
  return swap([
    '# ZzProbe',
    '',
    "A made-up chip for the checker's own tests.",
    'It is never part of the site.',
    '',
    `- Source: \`${PROBE_PATH}\``,
    `- Import: \`import { ZzProbe } from '${PACKAGE}';\``,
    '',
    '## When to use',
    '',
    '- In this test file only.',
    '',
    '## When not to use',
    '',
    '- Anywhere on the site: it is a probe.',
    '',
    '## How to use',
    '',
    '```tsx',
    EXAMPLE,
    '```',
    '',
    '## Props',
    '',
    '<!-- props:start -->',
    props,
    '<!-- props:end -->',
    '',
    '## Rules',
    '',
    '- Give it a label.',
    '',
  ].join('\n'));
}

const README = ['# Foundation', '', '<!-- index:start -->', '<!-- index:end -->', ''].join('\n');

/** A whole made-up foundation folder: the index, the probe, an internal helper and the docs index. */
function folder(files = {}) {
  const base = { 'index.ts': INDEX, 'zz-probe.tsx': PROBE, 'zz-probe-engine.ts': 'export const engine = 1;\n', 'README.md': README };
  return new Map(Object.entries({ ...base, ...files }).filter(([, text]) => text !== null));
}

/** The probe's Props section as the checker itself writes it. */
const writtenProps = (source = PROBE, index = INDEX) => propsSection(folder({ 'zz-probe.tsx': source, 'index.ts': index }), 'zz-probe.tsx');

/** A folder whose generated parts (each doc's props, the index) are what `--write` produces. */
function currentFolder(files = {}, swap = undefined) {
  const tree = folder({ 'zz-probe.md': probeDoc('', swap), ...files });
  for (const [name, text] of checkTree({ only: tree, write: 'memory' }).written) tree.set(name, text);
  return tree;
}

const problemsOf = (tree, options = {}) => checkTree({ only: tree, ...options }).problems;
const notUsed = line => new RegExp(`^${DOC_PATH.replace(/[./]/g, '\\$&')}:${line}: the example does not use a value of ${PROBE_PATH.replace(/[./]/g, '\\$&')} imported from "${PACKAGE.replace(/[./]/g, '\\$&')}"`);

test('the public modules are the files the index re-exports a value from', () => {
  const names = new Set(['index.ts', 'zz-a.tsx', 'zz-b.ts', 'zz-c.ts', 'zz-d.tsx', 'zz-inside.ts']);
  const index = [
    "export { ZzA, zzA as zzAlias } from './zz-a';",
    "export type { ZzBShape } from './zz-b';",
    "export * from './zz-c';",
    "export { ZzD } from './zz-d';",
    "export type { ZzDProps } from './zz-d';",
  ].join('\n');
  const modules = publicModules(index, names);
  assert.deepEqual([...modules.keys()].sort(), ['zz-a.tsx', 'zz-c.ts', 'zz-d.tsx']);
  assert.deepEqual([...modules.get('zz-a.tsx').names], [['ZzA', 'ZzA'], ['zzAlias', 'zzA']]);
  assert.equal(modules.get('zz-c.ts').everything, true);
  assert.deepEqual([...modules.get('zz-d.tsx').names.keys()], ['ZzD', 'ZzDProps']);
});

test('writes the props from the types: required first-hand, defaults from the signature, notes from the comments', () => {
  const props = writtenProps();
  assert.ok(props.includes('### `ZzProbe`'), props);
  assert.ok(props.includes('| `label` (required) | `string` |  | The words on the chip. |'), props);
  assert.ok(props.includes('| `tone` | `"calm" \\| "loud"` | `"calm"` |  |'), props);
  assert.ok(props.includes('| `onPress` | `(label: string) => void` |  |  |'), props);
  assert.ok(props.includes('- `useZzProbe(start: number): number`'), props);
  assert.ok(props.includes('- `ZZ_LIMIT`: `3`'), props);
  assert.ok(props.includes('- Types: `ZzProbeProps`'), props);
  assert.ok(!props.includes('zzInside'), 'a name the package does not export is not listed');
});

test("lists only the component's own props, and says where the rest come from", () => {
  const source = [
    'import * as React from "react";',
    'import * as DialogPrimitive from "@radix-ui/react-dialog";',
    'export function ZzProbe({ tone, ...rest }: React.ComponentProps<"button"> & { tone?: "calm" | "loud" }) {',
    '  return <button data-tone={tone} {...rest} />;',
    '}',
    'export function ZzPanel(props: React.ComponentProps<typeof DialogPrimitive.Content>) {',
    '  return <DialogPrimitive.Content {...props} />;',
    '}',
    'export const ZzRoot = DialogPrimitive.Root;',
  ].join('\n');
  const props = writtenProps(source, "export * from './zz-probe';\n");
  const part = name => props.slice(props.indexOf(`### \`${name}\``)).split('\n### ')[0];
  assert.ok(part('ZzProbe').includes('| `tone` | `"calm" \\| "loud"` |  |  |'), props);
  assert.ok(!part('ZzProbe').includes('onClick'), 'the button element owns onClick');
  assert.ok(part('ZzProbe').includes('It also takes every standard attribute of the HTML element it draws.'), props);
  assert.ok(part('ZzPanel').includes('No props of its own.'), props);
  assert.match(part('ZzPanel'), /It takes the props of the library part it wraps \(.*`@radix-ui\/react-dialog`.*\) and every standard attribute of the HTML element it draws\./);
  assert.ok(part('ZzRoot').includes('It takes the props of the library part it wraps (`@radix-ui/react-dialog`).'), props);
});

test('never writes a path of the machine it ran on', () => {
  const source = [
    'import { cva } from "class-variance-authority";',
    'import type { ZzTone } from "./zz-tone";',
    'export const zzVariants = cva("zz", { variants: { size: { sm: "zz-sm", md: "zz-md" } } });',
    'export function zzHue(tone: ZzTone) { return { tone }; }',
    'export function ZzProbe({ label }: { label: string }) { return <span>{label}</span>; }',
  ].join('\n');
  const props = propsSection(folder({ 'zz-probe.tsx': source, 'zz-tone.ts': 'export type ZzTone = "calm" | "loud";\n', 'index.ts': "export * from './zz-probe';\n" }), 'zz-probe.tsx');
  assert.ok(props.includes('- `zzVariants('), props);
  assert.ok(props.includes('import("class-variance-authority")'), props);
  assert.doesNotMatch(props, /node_modules|\/home\/|\/Users\/|[A-Z]:\\/);
});

test('passes a documented module whose doc is current', () => {
  assert.deepEqual(problemsOf(currentFolder()), []);
});

test('fails a public module that has no usage doc, says how to give it one, and leaves internal modules alone', () => {
  const problems = problemsOf(folder());
  assert.equal(problems.length, 1, problems.join('\n'));
  assert.ok(problems[0].startsWith(`${PROBE_PATH}: no usage doc. Add ${DOC_PATH} beside it with the sections ${SECTIONS.join(', ')}`), problems[0]);
  assert.ok(problems[0].endsWith(WRITE_HINT), problems[0]);
  assert.equal(WRITE_HINT, 'Run: pnpm --dir web docs:components -- --write');
});

test('fails a doc whose props no longer match the types', () => {
  const tree = currentFolder();
  tree.set('zz-probe.tsx', PROBE.replace('tone?: "calm" | "loud";', 'tone?: "calm" | "loud" | "bright";'));
  assert.deepEqual(problemsOf(tree), [`${DOC_PATH}: the Props section is out of date with ${PROBE_PATH}. ${WRITE_HINT}`]);
});

test('rewrites only the generated blocks of a doc that already exists', () => {
  const tree = currentFolder();
  const doc = tree.get('zz-probe.md');
  assert.ok(doc.includes('| `label` (required) | `string` |  | The words on the chip. |'));
  assert.equal(doc.replace(/<!-- props:start -->[\s\S]*<!-- props:end -->/, '<!-- props:start -->\n\n<!-- props:end -->'), probeDoc(''));
  const { written } = checkTree({ only: folder(), write: 'memory', undocumented: [PROBE_PATH] });
  assert.deepEqual([...written.keys()], [], 'no doc and no index is ever created');
});

test('fails an example that does not compile, at its line in the doc', () => {
  const problems = problemsOf(currentFolder({}, text => text.replace('tone="loud"', 'tone="angry"')));
  assert.equal(problems.length, 1, problems.join('\n'));
  // The fence opens on line 19 of the doc, so its fourth line is line 23.
  assert.match(problems[0], new RegExp(`^${DOC_PATH.replace(/[./]/g, '\\$&')}:23: the example does not compile: .*"angry".*not assignable`));
});

test('fails an example that never uses the module it documents', () => {
  const missingImport = currentFolder({}, text => text.replace(EXAMPLE, 'export const nothing = 1;'));
  const missing = problemsOf(missingImport);
  assert.equal(missing.length, 1, missing.join('\n'));
  assert.match(missing[0], notUsed(19));

  const unusedImport = currentFolder({}, text => text.replace(EXAMPLE, [`import { ZzProbe } from '${PACKAGE}';`, '', 'export const nothing = 1;'].join('\n')));
  const unused = problemsOf(unusedImport);
  assert.equal(unused.length, 1, unused.join('\n'));
  assert.match(unused[0], notUsed(19));
});

test('fails an example that shows another module instead of the documented one', () => {
  const badge = 'export function ZzBadge({ text }: { text: string }) { return <span>{text}</span>; }\n';
  const index = `${INDEX}export { ZzBadge } from './zz-badge';\n`;
  const other = [`import { ZzBadge } from '${PACKAGE}';`, '', 'export const Shown = () => <ZzBadge text="Hello" />;'].join('\n');
  const tree = currentFolder({ 'zz-badge.tsx': badge, 'index.ts': index }, text => text.replace(EXAMPLE, other));
  const problems = problemsOf(tree, { undocumented: [`${FOLDER}/zz-badge.tsx`] });
  assert.equal(problems.length, 1, problems.join('\n'));
  assert.match(problems[0], notUsed(19));
});

test('fails an example that uses only a type from the documented module', () => {
  for (const statement of [`import type { ZzProbeProps } from '${PACKAGE}';`, `import { type ZzProbeProps } from '${PACKAGE}';`]) {
    const typeOnly = [statement, '', 'export const defaults: ZzProbeProps = { label: "Hello" };'].join('\n');
    const problems = problemsOf(currentFolder({}, text => text.replace(EXAMPLE, typeOnly)));
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0], notUsed(19));
  }
});

test('refuses every TypeScript suppression directive, in the how-to and anywhere else', () => {
  for (const directive of ['expect-error', 'ignore', 'nocheck']) {
    const lines = [
      ...(directive === 'nocheck' ? ['// @ts-nocheck', ''] : []),
      `import { ZzProbe } from '${PACKAGE}';`,
      '',
      'export function SuppressedExample() {',
      ...(directive === 'nocheck' ? [] : [`  // @ts-${directive} a tone that does not exist`]),
      '  return <ZzProbe label="Hello" tone="angry" />;',
      '}',
    ];
    const refused = new RegExp(`:\\d+: @ts-${directive} is not allowed in a usage doc example$`);
    const howTo = problemsOf(currentFolder({}, text => text.replace(EXAMPLE, lines.join('\n'))));
    assert.ok(howTo.some(line => refused.test(line)), howTo.join('\n'));
    const elsewhere = problemsOf(currentFolder({}, text => text.replace('- Give it a label.', ['- Give it a label.', '', '```tsx', ...lines, '```'].join('\n'))));
    assert.ok(elsewhere.some(line => refused.test(line)), elsewhere.join('\n'));
  }
});

test('keeps the index in step with the docs, once there is a doc', () => {
  const tree = currentFolder();
  assert.ok(tree.get('README.md').includes("| [`ZzProbe`](zz-probe.md) | A made-up chip for the checker's own tests. |"), tree.get('README.md'));
  tree.set('README.md', README);
  assert.deepEqual(problemsOf(tree), [`${FOLDER}/README.md: the index of usage docs is out of date. ${WRITE_HINT}`]);
  tree.set('README.md', '# Foundation\n');
  assert.deepEqual(problemsOf(tree), [`${FOLDER}/README.md: the index needs the two markers <!-- index:start --> and <!-- index:end -->`]);
  const noIndex = currentFolder({ 'README.md': null });
  assert.deepEqual(problemsOf(noIndex), [`${FOLDER}/README.md: the index of usage docs is missing; add it with a title and the two markers <!-- index:start --> and <!-- index:end -->`]);
  assert.deepEqual(problemsOf(folder({ 'README.md': null }), { undocumented: [PROBE_PATH] }), [], 'with no doc yet there is no index to keep');
});

test('fails a doc that names a file the repository does not have', () => {
  const tree = currentFolder({}, text => text.replace('it is a probe.', 'it is a probe, unlike `packages/zz-nowhere/real.tsx`.'));
  assert.deepEqual(problemsOf(tree), [`${DOC_PATH}: names packages/zz-nowhere/real.tsx, which does not exist`]);
  const real = currentFolder({}, text => text.replace('it is a probe.', 'it is a probe, unlike `web/scripts/component-docs.mjs` or `packages/ui/src/foundation/zz-probe-engine.ts`.'));
  assert.deepEqual(problemsOf(real), []);
});

test('fails a doc with no module beside it, and a doc of an internal module', () => {
  const orphan = problemsOf(currentFolder({ 'zz-gone.md': probeDoc('') }));
  assert.ok(orphan.includes(`${FOLDER}/zz-gone.md: documents no source file (expected ${FOLDER}/zz-gone.tsx or .ts)`), orphan.join('\n'));
  const internal = problemsOf(currentFolder({ 'zz-probe-engine.md': probeDoc('') }));
  assert.ok(internal.includes(`${FOLDER}/zz-probe-engine.md: documents ${FOLDER}/zz-probe-engine.ts, which ${FOLDER}/index.ts does not re-export a value from; an internal module needs no usage doc`), internal.join('\n'));
});

test('passes an undocumented public module that is on the undocumented list', () => {
  assert.deepEqual(problemsOf(folder(), { undocumented: [PROBE_PATH] }), []);
});

test('fails a documented module that is still on the undocumented list', () => {
  assert.deepEqual(problemsOf(currentFolder(), { undocumented: [PROBE_PATH] }), [`${RATCHETS}: remove ${PROBE_PATH} from the undocumented list; it has its usage doc now`]);
});

test('fails a listed module that is no longer public', () => {
  assert.deepEqual(problemsOf(folder({ 'index.ts': 'export {};\n' }), { undocumented: [PROBE_PATH] }), [
    `${RATCHETS}: remove ${PROBE_PATH} from the undocumented list; ${FOLDER}/index.ts does not re-export a value from it`,
  ]);
});

test('the undocumented list cannot grow past the accepted list', () => {
  assert.deepEqual(problemsOf(folder(), { undocumented: [PROBE_PATH], accepted: [PROBE_PATH] }), []);
  assert.deepEqual(problemsOf(folder(), { undocumented: [PROBE_PATH], accepted: [] }), [
    `${RATCHETS}: the undocumented list cannot grow; ${PROBE_PATH} is not on the accepted list, so give it a usage doc instead`,
  ]);
  assert.deepEqual(problemsOf(folder(), { undocumented: [PROBE_PATH, PROBE_PATH] }), [`${RATCHETS}: ${PROBE_PATH} is on the undocumented list twice`]);
  assert.deepEqual(problemsOf(folder(), { undocumented: { list: [] } }), [`${RATCHETS}: componentDocs.undocumented must be a list of module paths`]);
});

test('a module added to the undocumented list in a commit stays off the accepted list', t => {
  const other = `${FOLDER}/zz-other.tsx`;
  const sources = {
    [`${FOLDER}/index.ts`]: "export { ZzProbe } from './zz-probe';\nexport { ZzOther } from './zz-other';\n",
    [PROBE_PATH]: PROBE,
    [other]: 'export function ZzOther() { return null; }\n',
    [`${FOLDER}/zz-other.md`]: '# ZzOther\n',
  };
  const listed = undocumented => ({componentDocs: {undocumented}});

  const branch = scratchHistory(t);
  branch.commit({...sources, [RATCHETS]: listed([PROBE_PATH])});
  branch.branch('feature');
  branch.commit({[RATCHETS]: listed([PROBE_PATH, other])});
  assert.deepEqual(acceptedUndocumented(branch.root), [PROBE_PATH]);
  assert.ok(problemsOf(folder(), {undocumented: [PROBE_PATH, other], accepted: acceptedUndocumented(branch.root)}).some(line => line.includes(`the undocumented list cannot grow; ${other}`)));

  // Before main holds the list, main's own modules bound it: a module documented there stays documented.
  const fresh = scratchHistory(t);
  fresh.commit(sources);
  fresh.branch('feature');
  fresh.commit({[RATCHETS]: listed([PROBE_PATH, other])});
  assert.deepEqual(acceptedUndocumented(fresh.root), [PROBE_PATH]);
});

test('the real foundation passes against the recorded undocumented list', () => {
  assert.deepEqual(componentDocsIssues(), []);
  assert.ok(acceptedUndocumented().every(entry => entry.startsWith(`${FOLDER}/`)));
});

const facts = {
  source: PROBE_PATH,
  names: new Set(['ZzProbe', 'ZZ_LIMIT', 'useZzProbe', 'ZzProbeProps']),
  docs: new Set([DOC_PATH, `${FOLDER}/select.md`, `${FOLDER}/README.md`]),
};
const shape = swap => docProblems(parseDoc(probeDoc('', swap)), DOC_PATH, facts);

test('passes the full doc shape', () => {
  assert.deepEqual(shape(text => text), []);
  assert.deepEqual(shape(text => text.replace('```tsx', '```tsx  ')), []);
  assert.deepEqual(parseDoc(probeDoc('')).sections.map(section => section.heading), SECTIONS);
});

test('needs every section, once, in order, with something in it', () => {
  const order = `${DOC_PATH}: sections must be exactly, in this order: When to use, When not to use, How to use, Props, Rules`;
  assert.deepEqual(shape(text => text.replace('## When not to use\n\n- Anywhere on the site: it is a probe.\n\n', '')), [order]);
  assert.deepEqual(shape(text => text.replace('## Rules', '## Notes')), [order]);
  assert.deepEqual(shape(text => text.replace('## Rules', '## How to use\n\n## Rules')), [order]);
  assert.deepEqual(shape(text => text.replace('- In this test file only.', '')), [`${DOC_PATH}: "When to use" needs at least one bullet`]);
  assert.deepEqual(shape(text => text.replace('- Give it a label.', 'Give it a label.')), [`${DOC_PATH}: "Rules" needs at least one bullet`]);
  assert.deepEqual(shape(text => text.replace(/```tsx[\s\S]*?```/, 'Use it.')), [`${DOC_PATH}: "How to use" needs at least one \`\`\`tsx example`]);
  assert.deepEqual(shape(text => text.replace('<!-- props:end -->', '')), [`${DOC_PATH}: "Props" needs the two markers <!-- props:start --> and <!-- props:end -->`]);
});

test('refuses every code fence except an exact tsx fence', () => {
  for (const opener of ['````tsx', '~~~tsx', '```tsx title="Example"', '```ts', '```typescript', '```js', '```']) {
    assert.ok(shape(text => text.replace('- Give it a label.', `${opener}\n- Give it a label.`)).includes(`${DOC_PATH}:35: only an exact \`\`\`tsx opener and exact \`\`\` closer are allowed`), opener);
  }
  assert.ok(shape(text => text.replace('- Give it a label.', '- Give it a label.\n\n```tsx\nconst hidden = true;')).includes(`${DOC_PATH}:37: the \`\`\`tsx fence opened here is not closed with an exact \`\`\` line`));
});

test('refuses indented code blocks and raw HTML code containers', () => {
  for (const code of ['    const hidden = true;', '\tconst hidden = true;']) {
    assert.ok(shape(text => text.replace('- Give it a label.', `${code}\n- Give it a label.`)).includes(`${DOC_PATH}:35: indented code blocks are not allowed; use an exact \`\`\`tsx fence`), code);
  }
  for (const tag of ['<pre>', '</pre>', '<code>', '</code>', '<code />', '<PRE class="x">']) {
    assert.ok(shape(text => text.replace('- Give it a label.', `${tag}\n- Give it a label.`)).includes(`${DOC_PATH}:35: raw HTML pre and code tags are not allowed; use an exact \`\`\`tsx fence`), tag);
  }
});

test('names the component, its file and a real import from the package', () => {
  assert.deepEqual(shape(text => text.replace('# ZzProbe', '# Probe chip')), [`${DOC_PATH}: the title must be a name ${PACKAGE} exports from ${PROBE_PATH} (one of ZzProbe, ZZ_LIMIT, useZzProbe, ZzProbeProps), found: Probe chip`]);
  assert.deepEqual(shape(text => text.replace('# ZzProbe', '# zzInside')), [`${DOC_PATH}: the title must be a name ${PACKAGE} exports from ${PROBE_PATH} (one of ZzProbe, ZZ_LIMIT, useZzProbe, ZzProbeProps), found: zzInside`]);
  assert.deepEqual(shape(text => text.replace(`${PROBE_PATH}\``, `${FOLDER}/other.tsx\``)), [`${DOC_PATH}: the Source line must be: - Source: \`${PROBE_PATH}\``]);
  assert.deepEqual(shape(text => text.replace('import { ZzProbe }', 'import { ZzProbe, ZzGone }')), [`${DOC_PATH}: the Import line names ZzGone, which ${PACKAGE} does not export from ${PROBE_PATH}`]);
  assert.deepEqual(shape(text => text.replace(`from '${PACKAGE}';\``, "from './zz-probe';`")), [`${DOC_PATH}: the Import line must be a named import from "${PACKAGE}"`]);
  assert.deepEqual(shape(text => text.replace(`from '${PACKAGE}';\``, `from "${PACKAGE}";\``)), []);
  assert.deepEqual(shape(text => text.replace("A made-up chip for the checker's own tests.\nIt is never part of the site.\n", '')), [`${DOC_PATH}: say what the module is in a short paragraph under the title`]);
});

test('refuses a named file that does not exist or carries a line number', () => {
  const known = { ...facts, exists: path => [PROBE_PATH, 'web/styles/foundation.css'].includes(path) };
  const told = sentence => docProblems(parseDoc(probeDoc('', text => text.replace('it is a probe.', sentence))), DOC_PATH, known);
  assert.deepEqual(told('see `web/styles/foundation.css`.'), []);
  assert.deepEqual(told('see `web/styles/gone.css`.'), [`${DOC_PATH}: names web/styles/gone.css, which does not exist`]);
  assert.deepEqual(told('see `web/styles/foundation.css:120`.'), [`${DOC_PATH}: names web/styles/foundation.css:120 with a line number; name the file alone, a line number goes stale`]);
  // A pattern is not a file, and a made-up name in running text is not a path.
  assert.deepEqual(told(`docs are \`${FOLDER}/<name>.md\`; use \`Select\` or \`ui-select\`, never \`web/**/x.tsx\`.`), []);
});

test('refuses a pointer to a doc that does not exist, and the long dash', () => {
  assert.deepEqual(shape(text => text.replace('it is a probe.', `use \`Select\` (\`${FOLDER}/select.md\`).`)), []);
  assert.deepEqual(shape(text => text.replace('it is a probe.', `use \`Chooser\` (\`${FOLDER}/chooser.md\`).`)), [`${DOC_PATH}: points at ${FOLDER}/chooser.md, which does not exist`]);
  assert.deepEqual(shape(text => text.replace('it is a probe.', 'it is a probe \u2014 really.')), [`${DOC_PATH}:15: use a plain hyphen or a new sentence, not the long dash`]);
});
