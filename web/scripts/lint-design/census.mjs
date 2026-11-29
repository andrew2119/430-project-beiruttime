/**
 * The census: every `bt-design/*` finding in the real tree, per rule and file, measured with
 * the web app's own lint config and every rule on everywhere in scope. recorded.json is this
 * output and nothing else; rules.test.mjs holds the two equal.
 *
 * Print it:  node web/scripts/lint-design/census.mjs
 */
import { ESLint } from 'eslint';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { acceptedCeilings, anchoredCopies, sourcesAt, unheldAtMain } from './anchors.mjs';
import { ROOT } from './components.mjs';
import { DESIGN_RULES, designSystemCensus } from './index.mjs';

/** The record, from the repository root. */
export const RECORD = 'web/scripts/lint-design/recorded.json';
const LINTED = /\.(?:js|jsx|mjs|cjs|ts|tsx|mts|cts)$/;
const censusLinter = () => new ESLint({cwd: ROOT, overrideConfigFile: 'web/eslint.config.mjs', overrideConfig: [designSystemCensus()]});
const sorted = counts => Object.fromEntries(
  Object.entries(counts).map(([rule, files]) => [rule, Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))]),
);

/** Per rule, each file with findings and how many, both in sorted order. */
export async function census() {
  const eslint = censusLinter();
  const counts = Object.fromEntries(DESIGN_RULES.map(rule => [rule, {}]));
  for (const result of await eslint.lintFiles(['web'])) {
    const file = relative(ROOT, result.filePath).split(sep).join('/');
    for (const {ruleId} of result.messages) {
      if (!DESIGN_RULES.includes(ruleId)) continue;
      counts[ruleId][file] = (counts[ruleId][file] ?? 0) + 1;
    }
  }
  return sorted(counts);
}

/**
 * The census of the bytes a commit holds, linted under today's config at their own paths: what
 * main had before a branch changed anything.
 */
export async function censusAt(root, commit) {
  const eslint = censusLinter();
  const counts = Object.fromEntries(DESIGN_RULES.map(rule => [rule, {}]));
  for (const [file, text] of sourcesAt(root, commit, ['web'], file => LINTED.test(file))) {
    const filePath = join(ROOT, file);
    if (await eslint.isPathIgnored(filePath)) continue;
    const [result] = await eslint.lintText(text, {filePath});
    for (const {ruleId} of result?.messages ?? []) if (DESIGN_RULES.includes(ruleId)) counts[ruleId][file] = (counts[ruleId][file] ?? 0) + 1;
  }
  return sorted(counts);
}

/**
 * The most the record may hold, per rule and file: no more than any anchored copy of the record
 * allows, and, for a rule main's copy does not hold, no more than a census of main's bytes finds.
 * @param {string} [root] the repository whose history anchors the record
 */
export async function acceptedRecord(root = ROOT) {
  const anchors = anchoredCopies(root, RECORD);
  const read = (data, rule) => (data[rule] && typeof data[rule] === 'object' ? data[rule] : null);
  const measured = new Map();
  if (unheldAtMain(anchors, DESIGN_RULES, read).length) for (const base of anchors.bases) measured.set(base, await censusAt(root, base));
  return acceptedCeilings(anchors, DESIGN_RULES, read, base => measured.get(base));
}

/**
 * Each record entry above its accepted ceiling, one line each: an entry may be lowered or
 * removed, never added or raised, committed or not.
 * @param {Record<string, Record<string, number>>} recorded
 * @param {Record<string, Record<string, number>>} accepted
 */
export function recordCeilingIssues(recorded, accepted) {
  const issues = [];
  for (const rule of DESIGN_RULES) for (const [file, count] of Object.entries(recorded[rule] ?? {})) {
    const ceiling = accepted[rule]?.[file] ?? 0;
    if (count > ceiling) issues.push(`${RECORD}: ${rule} for ${file} cannot grow past ${ceiling}; use the foundation component the rule names instead`);
  }
  return issues;
}

/**
 * Where the record and a census disagree, one line each: a file that breaks a rule with no
 * record, a recorded file that no longer breaks it, a count that moved, and a record that is
 * not a positive whole number or names no rule of the plugin.
 * @param {Record<string, Record<string, number>>} recorded
 * @param {Record<string, Record<string, number>>} measured
 * @returns {string[]}
 */
export function recordIssues(recorded, measured) {
  const issues = [];
  for (const rule of Object.keys(recorded)) if (!DESIGN_RULES.includes(rule)) issues.push(`${rule}: not a bt-design rule`);
  for (const rule of DESIGN_RULES) {
    const kept = recorded[rule] ?? {};
    const found = measured[rule] ?? {};
    for (const file of [...new Set([...Object.keys(kept), ...Object.keys(found)])].sort()) {
      const before = kept[file];
      const now = found[file] ?? 0;
      if (before !== undefined && !(Number.isInteger(before) && before > 0)) issues.push(`${file}: ${rule} is recorded as ${before}, and a record is a positive whole number`);
      else if (before === undefined) issues.push(`${file}: ${rule} has ${now} finding(s) and no record; use the foundation component the message names`);
      else if (now === 0) issues.push(`${file}: ${rule} no longer finds anything; remove the record so the rule holds this file`);
      else if (now !== before) issues.push(`${file}: ${rule} is recorded at ${before} and measured at ${now}`);
    }
  }
  return issues;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.stdout.write(`${JSON.stringify(await census(), null, 2)}\n`);
}
