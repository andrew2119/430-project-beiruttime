/**
 * `bt-design`, the web app's own lint plugin: rules that fail when application code builds by
 * hand something a foundation component (`@beirut-time/ui/foundation`) already is. The rules
 * read one list of components (components.mjs); this file names them, says where they apply,
 * and builds the two configs they run under. They judge only facts the source shows: final
 * JSX attribute values after React's source-order overrides, every alternative within a
 * conditional or logical expression, a foundation component through its own imported binding
 * however it is named locally, and every way the source writes to load a module. A value the
 * source does not show without running the code is allowed.
 *
 * Plain lint (`pnpm --filter beirut-time-web lint`, web/eslint.config.mjs) makes every rule a
 * hard error, except in a file recorded.json lists under that rule. The record holds, per
 * rule, how many findings each of those files has, and rules.test.mjs holds the record equal
 * to a census of the real tree. So the record is the only list: a file with no record gets
 * the hard error at once, and a file that stops breaking a rule must leave the record, after
 * which it gets the hard error by itself.
 */
import { readFileSync } from 'node:fs';
import { ROOT } from './components.mjs';
import { iconButtonName } from './rules/icon-button-name.mjs';
import { noNativeControl } from './rules/no-native-control.mjs';
import { noRecipeClass } from './rules/no-recipe-class.mjs';
import { noWrappedImport } from './rules/no-wrapped-import.mjs';

/** Per rule, the files that break it and how many times: measured, never written by hand. */
export const RECORDED = new URL('./recorded.json', import.meta.url);

export const plugin = {
  meta: {name: 'eslint-plugin-bt-design'},
  rules: {
    'no-native-control': noNativeControl,
    'no-wrapped-import': noWrappedImport,
    'no-recipe-class': noRecipeClass,
    'icon-button-name': iconButtonName,
  },
};

/** The rules by the names lint messages and the record use (`bt-design/no-native-control`). */
export const DESIGN_RULES = Object.keys(plugin.rules).map(name => `bt-design/${name}`);

const EXTENSIONS = '{js,jsx,mjs,cjs,ts,tsx,mts,cts}';
/**
 * Where the rules apply, from the repository root: the web app's own code. The shared package
 * is where the plain elements, the wrapped libraries and the recipe classes belong; a test or
 * a fixture may build any of them to prove a point; the build scripts draw no interface; and
 * the public folder is served to the browser as written.
 */
export const DESIGN_SCOPE = {
  basePath: ROOT,
  files: [`web/**/*.${EXTENSIONS}`],
  ignores: ['packages/ui/src/**', 'web/scripts/**', 'web/tests/**', 'web/public/**', `**/*.{test,spec}.${EXTENSIONS}`, '**/fixtures/**'],
};

const everyRule = level => Object.fromEntries(DESIGN_RULES.map(rule => [rule, level]));

/** A file path as a pattern that matches that one file: a Next folder such as `[id]` or
 *  `(app)` is otherwise read as pattern syntax. */
const exactly = file => file.replace(/[\\*?[\]{}()!+@]/g, '\\$&');

/** The record as recorded.json holds it. */
export const readRecorded = () => JSON.parse(readFileSync(RECORDED, 'utf8'));

/**
 * Plain lint's config: every rule an error in scope, then each rule off for the files the
 * record lists under it.
 * @param {Record<string, Record<string, number>>} [recorded] Per rule, the recorded count of
 *   each file; read from recorded.json when not given.
 * @returns {import("eslint").Linter.Config[]}
 */
export function designSystem(recorded = readRecorded()) {
  const config = [{name: 'bt-design/rules', ...DESIGN_SCOPE, plugins: {'bt-design': plugin}, rules: everyRule('error')}];
  for (const rule of DESIGN_RULES) {
    const files = Object.keys(recorded[rule] ?? {}).filter(file => recorded[rule][file] > 0);
    if (files.length) config.push({name: `bt-design/recorded/${rule}`, basePath: ROOT, files: files.map(exactly), rules: {[rule]: 'off'}});
  }
  return config;
}

/**
 * The census's addition, placed after plain lint's config: every rule on again in every file
 * in scope, so a recorded file is counted too. It names no plugin of its own; plain lint's
 * config has registered it for the same files.
 * @returns {import("eslint").Linter.Config}
 */
export function designSystemCensus() {
  return {name: 'bt-design/census', ...DESIGN_SCOPE, rules: everyRule('error')};
}
