import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, cssDeclarations, sourceFiles } from './check-ui-rules.mjs';
import { acceptedCeilings, anchoredCopies, sourcesAt } from './lint-design/anchors.mjs';

/** Every margin, padding and gap reads the shared 4px spacing scale. Stylesheets
 * use the spacing tokens; components use the framework's spacing steps. A literal
 * length, or a property that does not resolve to the scale, is one finding. The
 * recorded count per file may only fall. */
export const SPACING_CHECK = 'bt-spacing-token';
export const SPACING_LEDGER = 'web/scripts/spacing-baseline.json';

const SPACING_PROP = /^(?:margin|padding)(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?$|^(?:row-|column-)?gap$/;
const SPACING_TOKEN = /^--(?:bt|ds)-(?:space|gap|pad)-[\w-]+$/;
const SHARED_EDGES = new Set(['--bt-border-width']);
const LENGTH = /(?<![\w.-])-?(\d+(?:\.\d+)?|\.\d+)(?:px|r?em|r?lh|ex|ch|cap|ic|[sld]?v(?:w|h|i|b|min|max)|cq(?:w|h|i|b|min|max)|cm|mm|q|in|pt|pc)(?![\w-])/gi;

/** Removes each `name(...)` call the visitor accepts, leaving one space; returns
 * null as soon as the visitor refuses one. */
function replaceCalls(value, name, visit) {
  let out = '';
  for (let at = 0; at < value.length;) {
    const opener = new RegExp(`^${name}\\(`, 'i').exec(value.slice(at));
    if (!opener || /[\w-]/.test(value[at - 1] ?? '')) { out += value[at++]; continue; }
    let depth = 1, end = at + opener[0].length;
    for (; end < value.length && depth; end++) { if (value[end] === '(') depth++; if (value[end] === ')') depth--; }
    const inner = value.slice(at + opener[0].length, end - 1);
    const comma = topLevelComma(inner);
    const accepted = comma < 0 ? visit(inner.trim(), null) : visit(inner.slice(0, comma).trim(), inner.slice(comma + 1).trim());
    if (!accepted) return null;
    out += ' ';
    at = end;
  }
  return out;
}
function topLevelComma(value) {
  let depth = 0;
  for (let at = 0; at < value.length; at++) {
    if (value[at] === '(') depth++;
    else if (value[at] === ')') depth--;
    else if (value[at] === ',' && !depth) return at;
  }
  return -1;
}

/** One value is clean when only scale references, safe-area insets, the shared
 * edge width, unitless numbers, percentages, zero and keywords remain. */
export function cleanSpacingValue(value, cleanProperty = () => false) {
  const fallback = rest => rest === null || cleanSpacingValue(rest, cleanProperty);
  let rest = replaceCalls(value, 'var', (name, other) => (SPACING_TOKEN.test(name) || SHARED_EDGES.has(name) || cleanProperty(name)) && fallback(other));
  if (rest === null) return false;
  rest = replaceCalls(rest, 'env', (name, other) => /^safe-area-inset-(?:top|right|bottom|left)$/.test(name) && fallback(other));
  if (rest === null) return false;
  return ![...rest.matchAll(LENGTH)].some(match => Number(match[1]) !== 0);
}

/** Custom properties declared in the scanned stylesheets, by name. */
export function spacingProperties(sources) {
  const values = new Map();
  for (const [file, source] of Object.entries(sources)) {
    if (!file.endsWith('.css')) continue;
    for (const entry of cssDeclarations(source)) if (entry.prop.startsWith('--')) values.set(entry.prop, [...(values.get(entry.prop) ?? []), entry.value]);
  }
  const known = new Map();
  const clean = (name, seen = new Set()) => {
    if (known.has(name)) return known.get(name);
    if (seen.has(name) || !values.has(name)) return false;
    const result = values.get(name).every(value => cleanSpacingValue(value, next => clean(next, new Set([...seen, name]))));
    if (!seen.size) known.set(name, result);
    return result;
  };
  return clean;
}

/** The number library sizes its own fade mask with `--number-flow-mask-height`
 * (default 0.25em) and the run must be padded by exactly that, rounded to whole
 * pixels, or the digits clip. This one declaration, in this one host, is the
 * library's measure rather than ours; any other value is still a finding. */
export const LIBRARY_SPACING = Object.freeze([Object.freeze({
  file: 'web/styles/bt-components.css', prop: 'padding-block',
  value: 'calc(round(nearest, calc(var(--number-flow-mask-height, 0.25em) / 2), 1px) * 2)',
})]);
const librarySpacing = (file, entry) => LIBRARY_SPACING.some(allowed => allowed.file === file && allowed.prop === entry.prop && allowed.value === entry.value.trim());

const lineOf = (source, offset) => source.slice(0, offset).split('\n').length;
const CLASS_ARBITRARY = /(?<![\w-])-?(?:m[trblxyse]?|p[trblxyse]?|gap(?:-[xy])?|space-[xy])-(?:\[([^\]\s'"`]+)\]|\((--[\w-]+)\))/g;
const STYLE_KEY = /\b(?:margin|padding)(?:Top|Right|Bottom|Left|Inline|Block|InlineStart|InlineEnd|BlockStart|BlockEnd)?\s*:\s*(?:(['"`])((?:(?!\1).)*)\1|(-?\d+(?:\.\d+)?)(?![\w.]))|\b(?:gap|rowGap|columnGap)\s*:\s*(?:(['"`])((?:(?!\4).)*)\4|(-?\d+(?:\.\d+)?)(?![\w.]))/g;

/** Findings in one file: `{line, value}` for each spacing value off the scale. */
export function spacingIssues(file, source, cleanProperty = () => false) {
  const issues = [];
  if (file.endsWith('.css')) {
    for (const entry of cssDeclarations(source)) if (SPACING_PROP.test(entry.prop) && !librarySpacing(file, entry) && !cleanSpacingValue(entry.value, cleanProperty)) issues.push({ line: lineOf(source, entry.offset), value: `${entry.prop}: ${entry.value}` });
    return issues;
  }
  for (const match of source.matchAll(CLASS_ARBITRARY)) {
    const clean = match[1] !== undefined ? cleanSpacingValue(match[1].replaceAll('_', ' '), cleanProperty) : SPACING_TOKEN.test(match[2]) || cleanProperty(match[2]);
    if (!clean) issues.push({ line: lineOf(source, match.index), value: match[0] });
  }
  for (const match of source.matchAll(STYLE_KEY)) {
    const text = match[2] ?? match[5], number = match[3] ?? match[6];
    const clean = number !== undefined ? Number(number) === 0 : !text.includes('${') && cleanSpacingValue(text, cleanProperty);
    if (!clean) issues.push({ line: lineOf(source, match.index), value: match[0] });
  }
  return issues;
}

/** Finding counts for every production stylesheet and component, by file. */
export function measureSpacing(root = ROOT) {
  return countSpacing(Object.fromEntries(sourceFiles(root).map(file => [file, readFileSync(join(root, file), 'utf8')])));
}

/** A count may not rise above the record, the record must fall with the count,
 * and the record itself may not rise above the ceiling its anchors allow. */
export function spacingRegressions(current, ledger, accepted = null) {
  const failures = [];
  for (const [file, count] of Object.entries(current)) if (count > (ledger[file] ?? 0)) failures.push(`${file}: ${SPACING_CHECK} ${count} > ${ledger[file] ?? 0}`);
  for (const [file, count] of Object.entries(ledger)) {
    if (!Number.isSafeInteger(count) || count < 1) failures.push(`${file}: ${SPACING_CHECK} record must be a positive whole count`);
    else if ((current[file] ?? 0) < count) failures.push(`${file}: lower the recorded ${SPACING_CHECK} count to ${current[file] ?? 0}`);
    if (accepted && count > (accepted[file] ?? 0)) failures.push(`${file}: ${SPACING_CHECK} record cannot grow or return`);
  }
  return failures;
}

const SKIPPED_FOLDERS = ['node_modules', '.next', 'tests', 'scripts', 'public'];
const productionPath = path => /\.(?:[cm]?[jt]sx?|css)$/.test(path) && !/\.(?:test|spec|d)\.[^.]+$|(?:^|\/)vitest\.config\.|\.generated\./.test(path) && !path.split('/').slice(0, -1).some(part => SKIPPED_FOLDERS.includes(part));

/** The text of every file the check reads, as it stands at `commit`. */
export const spacingSourcesAt = (root, commit) => Object.fromEntries(sourcesAt(root, commit, ['web', 'packages/ui/src'], productionPath));

/** Finding counts by file in the given sources, read the same way as the working tree. */
export function countSpacing(sources) {
  const clean = spacingProperties(sources);
  const counts = {};
  for (const [file, source] of Object.entries(sources)) {
    const found = spacingIssues(file, source, clean).length;
    if (found) counts[file] = found;
  }
  return counts;
}

/**
 * The accepted ceiling, read through the shared anchors: no more than any anchored copy of the
 * record allows, and, while no copy at main holds the record, no more than main's own bytes
 * measure, so the record starts at the spacing debt main already had and never at what a branch
 * adds. With no main here it throws rather than pass.
 */
export function acceptedSpacing(root = ROOT) {
  const read = (data, check) => {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(`${SPACING_LEDGER} is not a record of counts by file`);
    return check === SPACING_CHECK ? data : null;
  };
  const measure = base => ({ [SPACING_CHECK]: countSpacing(spacingSourcesAt(root, base)) });
  return acceptedCeilings(anchoredCopies(root, SPACING_LEDGER), [SPACING_CHECK], read, measure)[SPACING_CHECK];
}

export function run(args = process.argv.slice(2), root = ROOT) {
  if (args.some(arg => arg !== '--report')) throw new Error('Use --report to print the counts; the record is never regenerated.');
  const current = measureSpacing(root);
  if (args.includes('--report')) { console.log(JSON.stringify(current, null, 2)); return 0; }
  const ledger = JSON.parse(readFileSync(join(root, SPACING_LEDGER), 'utf8'));
  const failures = spacingRegressions(current, ledger, acceptedSpacing(root));
  if (failures.length) { console.error(failures.join('\n')); return 1; }
  console.log(`Spacing check passed; ${Object.keys(ledger).length} recorded files keep their counts. New spacing reads the scale.`);
  return 0;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = run(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
