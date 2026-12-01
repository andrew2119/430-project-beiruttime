import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// Dates, numbers and money read the same on every route only when one shared formatter writes them.
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CONSTRUCTORS = new Set(['DateTimeFormat', 'NumberFormat', 'RelativeTimeFormat']);
const CALLS = new Set(['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString', 'toFixed']);

// Pages that still format directly, with how often. The list is empty and stays
// empty: a page that needs a new shape gets it from the foundation formatter.
const PENDING: Record<string, number> = {};
// Reads Beirut wall-clock fields to interpret a typed time; it never writes text a
// person sees. Only this one formatter, only ever read field by field, is allowed.
const PARSER = { file: 'web/gateway/beirut-time.ts', found: ['Intl.DateTimeFormat'], binding: 'formatter' };

function parse(file: string, text: string) {
  const kind = file.endsWith('x') ? ts.ScriptKind.TSX : file.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
}

/** The name a member is read by, written either as `a.name` or as `a['name']`. */
function member(node: ts.Node): { owner: ts.Expression; name: string } | undefined {
  if (ts.isPropertyAccessExpression(node)) return { owner: node.expression, name: node.name.text };
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) return { owner: node.expression, name: node.argumentExpression.text };
  return undefined;
}

function isIntl(node: ts.Expression): boolean {
  if (ts.isIdentifier(node)) return node.text === 'Intl';
  const read = member(node);
  return !!read && read.name === 'Intl' && ts.isIdentifier(read.owner) && read.owner.text === 'globalThis';
}

function rawFormatCalls(file: string, text: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    const read = member(node);
    if (read && CONSTRUCTORS.has(read.name) && isIntl(read.owner)) found.push(`Intl.${read.name}`);
    if (ts.isCallExpression(node)) {
      const called = member(node.expression);
      if (called && CALLS.has(called.name)) found.push(called.name);
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(file, text));
  return found;
}

/** Every way a file uses a variable, so an allowed formatter cannot start writing text. */
function usesOf(file: string, text: string, binding: string): string[] {
  const uses: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && node.text === binding && !(ts.isVariableDeclaration(node.parent) && node.parent.name === node)) {
      const read = member(node.parent);
      uses.push(read && read.owner === node ? read.name : 'passed on');
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(file, text));
  return uses;
}

/** What breaks the rule, given the direct formatting found in each file. */
function breaches(found: ReadonlyMap<string, string[]>, pending: Record<string, number>): string[] {
  const direct = [...found].flatMap(([file, calls]) => {
    if (file === PARSER.file) return calls.join() === PARSER.found.join() ? [] : [`${file}: only ${PARSER.found.join()} is allowed here, found ${calls.join(', ')}`];
    if (!(file in pending)) return calls.map((call) => `${file}: ${call}`);
    return calls.length > pending[file] ? [`${file}: ${calls.length} direct calls, ${pending[file]} allowed`] : [];
  });
  const stale = Object.entries(pending)
    .filter(([file, count]) => (found.get(file)?.length ?? 0) < count || count < 1)
    .map(([file, count]) => {
      const left = found.get(file)?.length ?? 0;
      return left ? `${file}: lower the allowed count from ${count} to ${left}` : `${file}: nothing formats directly here, drop it from the list`;
    });
  return [...direct, ...stale];
}

const productSource = (file: string) => /\.(ts|tsx|js|jsx|mjs)$/.test(file) && !file.endsWith('.d.ts') && !/^web\/(tests|scripts)\//.test(file) && !/\.(test|spec)\.[^/]+$/.test(file);

describe('raw date, number and locale string calls', () => {
  it('are recognised in every spelling, and nowhere else', () => {
    const source = "const a = new Intl.DateTimeFormat('en'); const b = n.toLocaleString(locale); const c = (n / 100).toFixed(2); const d = new globalThis.Intl.NumberFormat('ar'); const e = new Intl['NumberFormat']('en'); const f = n['toLocaleString'](); const g = new globalThis['Intl']['RelativeTimeFormat']('en'); const h = name.toLocaleLowerCase('en'); // Intl.NumberFormat\nconst i = 'toFixed(2)';";
    expect(rawFormatCalls('web/features/x/view.tsx', source)).toEqual(['Intl.DateTimeFormat', 'toLocaleString', 'toFixed', 'Intl.NumberFormat', 'Intl.NumberFormat', 'toLocaleString', 'Intl.RelativeTimeFormat']);
  });

  it('fail on a new file, on one more call in a pending page and on a count left too high', () => {
    const found = new Map([['web/features/x/view.tsx', ['toFixed']], ['web/features/y/view.tsx', ['toFixed', 'toFixed']], ['web/features/z/view.tsx', ['toFixed']]]);
    expect(breaches(found, { 'web/features/y/view.tsx': 1, 'web/features/z/view.tsx': 2, 'web/features/gone/view.tsx': 1 })).toEqual([
      'web/features/x/view.tsx: toFixed',
      'web/features/y/view.tsx: 2 direct calls, 1 allowed',
      'web/features/z/view.tsx: lower the allowed count from 2 to 1',
      'web/features/gone/view.tsx: nothing formats directly here, drop it from the list',
    ]);
    expect(breaches(new Map([['web/features/y/view.tsx', ['toFixed']]]), { 'web/features/y/view.tsx': 1 })).toEqual([]);
  });

  it('allow the time parser its one formatter and nothing in its place', () => {
    expect(breaches(new Map([[PARSER.file, ['Intl.DateTimeFormat']]]), {})).toEqual([]);
    expect(breaches(new Map([[PARSER.file, ['toLocaleString']]]), {})).toHaveLength(1);
    expect(breaches(new Map([[PARSER.file, ['Intl.DateTimeFormat', 'toFixed']]]), {})).toHaveLength(1);
    expect(usesOf(PARSER.file, 'const formatter = make(); formatter.formatToParts(0); formatter.format(0); show(formatter);', 'formatter')).toEqual(['formatToParts', 'format', 'passed on']);
  });

  it('are gone from every page, so every number on the site shares one digit shape', () => {
    expect(PENDING).toEqual({});
  });

  it('are gone from every part of the watch page, so its numbers share one digit shape', () => {
    const page = ['web/features/discovery/watch-view.tsx', 'web/features/discovery/seller-view.tsx', 'web/features/discovery/history.tsx', 'web/features/discovery/url-state.ts', 'web/features/live-bids/live-auction.tsx', 'web/features/live-bids/projection.ts', 'web/features/auction-management/api.ts'];
    expect(page.flatMap((file) => rawFormatCalls(file, readFileSync(join(ROOT, file), 'utf8')).map((call) => `${file}: ${call}`))).toEqual([]);
  });

  it('stay inside the foundation formatter across web product source', () => {
    const listed = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', 'web'], { cwd: ROOT, encoding: 'utf8' });
    const files = listed.split('\n').filter((file) => file && existsSync(join(ROOT, file)) && productSource(file));
    expect(files.length, 'web product source is visible to the rule').toBeGreaterThan(100);
    const found = new Map(files.map((file) => [file, rawFormatCalls(file, readFileSync(join(ROOT, file), 'utf8'))] as const).filter(([, calls]) => calls.length > 0));
    expect(breaches(found, PENDING), 'format through formatDateTime, formatDate, formatMoney, formatAmount or formatNumber from the foundation').toEqual([]);
    expect(found.has(PARSER.file), 'the parser allowance is still needed').toBe(true);
    expect(usesOf(PARSER.file, readFileSync(join(ROOT, PARSER.file), 'utf8'), PARSER.binding)).toEqual(['formatToParts']);
  }, 60_000);
});

// Text set apart from its sentence goes through the two shared parts: Verbatim (or
// verbatim() where only a string fits) for a reference shown exactly as written,
// left to right, and Figure for a formatted number kept in the page's direction.
// Typed fields keep their own dir; a person's own words use a bare <bdi>, or
// ownWords() where only a string fits.
const APART: readonly (readonly [RegExp, string])[] = [
  [/<(bdi|span|small|strong|p|div)\b[^>]*\bdir=(?:"ltr"|'ltr'|\{\s*['"]ltr['"]\s*\})/g, 'a hand-made left-to-right run'],
  [/\bBidiReference\b/g, 'BidiReference'],
  [/\\u206[6-9]|[\u2066-\u2069]/g, 'an isolate mark'],
];
function apartBreaches(file: string, text: string): string[] {
  return APART.flatMap(([pattern, name]) => [...text.matchAll(pattern)].map(() => `${file}: ${name}`));
}

describe('text set apart from its sentence', () => {
  it('is recognised in every hand-made spelling, and not in typed fields', () => {
    const source = `<bdi dir="ltr">{id}</bdi> <span className="x" dir='ltr'>{n}</span> <bdi dir={'ltr'}>{m}</bdi> <BidiReference>{r}</BidiReference> const a = \`\\u2066\${id}\\u2069\`; <Input dir="ltr" value={v}/> <Textarea dir="ltr"/> <bdi>{name}</bdi>`;
    expect(apartBreaches('web/features/x/view.tsx', source)).toEqual([
      'web/features/x/view.tsx: a hand-made left-to-right run',
      'web/features/x/view.tsx: a hand-made left-to-right run',
      'web/features/x/view.tsx: a hand-made left-to-right run',
      'web/features/x/view.tsx: BidiReference',
      'web/features/x/view.tsx: BidiReference',
      'web/features/x/view.tsx: an isolate mark',
      'web/features/x/view.tsx: an isolate mark',
    ]);
  });

  it('goes through Verbatim, verbatim() or Figure across web product source', () => {
    const listed = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', 'web'], { cwd: ROOT, encoding: 'utf8' });
    const files = listed.split('\n').filter((file) => file && existsSync(join(ROOT, file)) && productSource(file) && !file.startsWith('web/public/'));
    expect(files.length, 'web product source is visible to the rule').toBeGreaterThan(100);
    expect(files.flatMap((file) => apartBreaches(file, readFileSync(join(ROOT, file), 'utf8'))), 'use Verbatim or verbatim() for a reference and Figure for a number from @beirut-time/ui/foundation').toEqual([]);
  }, 60_000);
});
