import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { cssDeclarations } from './ui-source.mjs';
import { acceptedCeilings, anchoredCopies, byCheck, sourcesAt } from './lint-design/anchors.mjs';

/** One system per page: the five families (buttons, cards, chips, tabs and toggles) come from the
 * foundation, every action button goes through the one Button, raised, and nothing is drawn by hand. */
export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const RATCHETS = 'web/scripts/lint-design/ratchets.json';
export const ONE_SYSTEM_CHECKS = Object.freeze({
  'raw-button': 'BT-UI-73', 'clickable-box': 'BT-UI-73', 'drawn-button': 'BT-UI-73',
  'flat-action': 'BT-UI-75', 'dashed-button': 'BT-UI-76',
  'root-import': 'BT-UI-78', 'family-redraw': 'BT-UI-78',
  'hand-built-tab': 'BT-UI-78', 'hand-built-toggle': 'BT-UI-78', 'hand-built-card': 'BT-UI-78', 'hand-built-chip': 'BT-UI-78',
  'second-tab-row': 'BT-UI-95',
});
/** Older tab and toggle parts; under any import path each one draws a second tab row. */
const SECOND_TAB_PARTS = new Set(['HeaderTabs', 'SegmentedGroup', 'SegmentedItem']);
const CHOICE_TAGS = new Set(['button', 'a', 'Button', 'ButtonLink', 'Link']);
/** The controls' own parts draw their native buttons; every other check still reads them for dashes. A filter
 * chip's own remove X is one of those parts: it sits inside the chip, sized and coloured with it. So are a range
 * calendar's day grid and month arrows: native day buttons and flat icon arrows drawn as the calendar itself. */
export const INTERNALS = Object.freeze([
  'packages/ui/src/button.tsx',
  // The older ButtonLink part, rewritten in PR 444.
  'packages/ui/src/button-link.tsx',
  'packages/ui/src/foundation/button.tsx', 'packages/ui/src/filter-chips.tsx',
  'packages/ui/src/foundation/range-calendar.tsx',
  'packages/ui/src/switch.tsx', 'packages/ui/src/select.tsx', 'packages/ui/src/select-menu.tsx',
  'packages/ui/src/foundation/segmented.tsx',
  'packages/ui/src/foundation/select.tsx', 'packages/ui/src/foundation/select-options.tsx', 'packages/ui/src/foundation/select-caption.tsx',
]);
/** The offline page is served by the worker with no app code or styles, so it draws a plain form button. */
export const EXEMPT = Object.freeze(['web/public/sw.js']);
/** The shell's own folder, and any folder inside it, may draw a foundation Button, ButtonLink or
 * PopoverTrigger as a row of its navigation, when every class value it can give holds the exact
 * class token below: a row is a destination, not a flat action. */
export const NAVIGATION_ROWS = Object.freeze({ folder: 'web/shell/foundation/', token: 'bt-destination', parts: ['Button', 'ButtonLink', 'PopoverTrigger'] });
/** Redlines draw every control's target dashed on purpose, only while the overlay is switched on. */
const OVERLAY = /\[data-redlines\]/;

const PAGE = /^web\//;
const PAGE_SHEET = /^web\/features\//;
const INTERACTIVE = new Set(['button', 'a', 'input', 'select', 'textarea', 'summary', 'option', 'details']);
const LINKISH = new Set(['a', 'Link', 'label', 'span', 'div', 'li']);
const BUTTON_WORDS = new Set(['btn', 'button', 'chonk', 'iconbtn']);
const BUTTON_HINTS = new Set([...BUTTON_WORDS, 'upload', 'square', 'cta']);
const FAMILY_WORDS = { card: 'card', chip: 'chip', chips: 'chip', pill: 'chip', pills: 'chip', badge: 'chip', tab: 'tab', tabs: 'tab', tablist: 'tab', toggle: 'toggle', switch: 'toggle' };
const MODIFIERS = new Set(['primary', 'neutral', 'destructive', 'default', 'outline', 'ghost', 'sm', 'md', 'lg', 'icon', 'small']);
const PAINT = /^(?:background|border|box-shadow|outline|color$)/;
/** The pop-up parts that draw a button of their own: each one is an action like any other. */
const ACTION_PARTS = new Set(['DialogTrigger', 'DialogClose', 'SheetTrigger', 'SheetClose', 'PopoverTrigger', 'DropdownMenuTrigger']);
/** The headless pop-up packages, whose Trigger and Close parts draw a native button, as do the
 * alert dialog's Cancel and Action. */
const HEADLESS = /^@radix-ui\/react-(dialog|popover|dropdown-menu|alert-dialog)$/;
const buttonParts = pack => (pack === 'alert-dialog' ? ['Trigger', 'Close', 'Cancel', 'Action'] : ['Trigger', 'Close']);
/** The button part `name` is in a headless package, or null for every other export: a named
 * import under either exported name (`Close` or `DialogClose` from the dialog package), or the
 * plain name read off a namespace import. Only Close is the close X; Cancel and Action are
 * labelled actions like any other. */
function headlessPart(pack, name, prefixed = true) {
  const prefix = prefixed ? pack.replace(/(?:^|-)(\w)/g, (_, letter) => letter.toUpperCase()) : '';
  const part = new RegExp(`^(?:${prefix})?(${buttonParts(pack).join('|')})$`).exec(name)?.[1];
  return part ? { from: 'headless', close: part === 'Close' } : null;
}
const FOUNDATION = 'packages/ui/src/foundation/';

const sourceExtension = /\.(?:tsx|ts|jsx|js|mjs|css)$/;
const notSource = /\.(?:test|spec|d)\.[^.]+$|\.generated\.|(?:^|\/)vitest\.config\./;
const skippedFolders = new Set(['node_modules', '.next', 'tests', 'scripts', 'fixtures']);
export const auditable = file => sourceExtension.test(file) && !notSource.test(file) && !file.split('/').some(part => skippedFolders.has(part));

export function auditFiles(root = ROOT) {
  const files = [];
  const walk = folder => {
    if (!existsSync(join(root, folder))) return;
    for (const entry of readdirSync(join(root, folder), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = posix.join(folder, entry.name);
      if (entry.isDirectory()) { if (!skippedFolders.has(entry.name)) walk(path); }
      else if (auditable(path)) files.push(path);
    }
  };
  walk('web'); walk('packages/ui/src');
  return files.sort();
}

/** The last part of a class token, with its tone or size modifier taken off, names its family. */
function familyOf(token) {
  const parts = token.replace(/^[!-]+|!$/g, '').split(/:(?![^[]*\])/).at(-1).split('-');
  while (parts.length > 1 && MODIFIERS.has(parts.at(-1))) parts.pop();
  const last = parts.at(-1);
  if (BUTTON_WORDS.has(last)) return 'button';
  return FAMILY_WORDS[last] ?? null;
}
const isButtonHint = token => token.split('-').some(part => BUTTON_HINTS.has(part));

function stringsIn(node) {
  const found = [];
  const visit = child => {
    if (ts.isStringLiteralLike(child)) found.push(child.text);
    else if (ts.isTemplateExpression(child)) { found.push(child.head.text); for (const span of child.templateSpans) { visit(span.expression); found.push(span.literal.text); } }
    else ts.forEachChild(child, visit);
  };
  if (node) visit(node);
  return found;
}
const tokensIn = node => stringsIn(node).flatMap(text => text.split(/\s+/)).filter(Boolean);
/** True only when every class value the expression can give holds the exact token: a plain string,
 * the fixed text of a template, or every branch of a condition. A token reached only through `&&`,
 * `||`, an object key or a call argument may be missing from the class list, so it never counts. */
function alwaysHolds(node, token) {
  if (!node || node === true) return false;
  if (ts.isJsxExpression(node)) return alwaysHolds(node.expression, token);
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)) return alwaysHolds(node.expression, token);
  if (ts.isStringLiteralLike(node)) return node.text.split(/\s+/).includes(token);
  // Each interpolation stands in as a character that is not a space, so the token only counts
  // where the template's own text sets it apart from what is filled in.
  if (ts.isTemplateExpression(node)) return [node.head.text, ...node.templateSpans.map(span => span.literal.text)].join('\0').split(/\s+/).includes(token);
  if (ts.isConditionalExpression(node)) return alwaysHolds(node.whenTrue, token) && alwaysHolds(node.whenFalse, token);
  return false;
}
function callsNamed(node, name) {
  let hit = false;
  const visit = child => { if (ts.isCallExpression(child) && ts.isIdentifier(child.expression) && child.expression.text === name) hit = true; else ts.forEachChild(child, visit); };
  if (node) visit(node);
  return hit;
}

function importOrigins(file, source) {
  const origins = new Map(), headless = new Map(), headlessNamed = new Map(), names = new Map(), namespaces = new Map();
  let rootImport = false;
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const from = statement.moduleSpecifier.text;
    if (from === '@beirut-time/ui') rootImport = true;
    let origin = null;
    if (from === '@beirut-time/ui') origin = 'root';
    else if (from === '@beirut-time/ui/foundation') origin = 'foundation';
    else if (from.startsWith('.') && file.startsWith('packages/ui/src/')) {
      const target = posix.normalize(posix.join(posix.dirname(file), from));
      origin = target.startsWith('packages/ui/src/foundation') ? 'foundation' : 'root';
    }
    const named = statement.importClause?.namedBindings;
    if (named && ts.isNamedImports(named)) for (const element of named.elements) names.set(element.name.text, (element.propertyName ?? element.name).text);
    const pack = HEADLESS.exec(from)?.[1];
    if (pack && named && ts.isNamespaceImport(named)) headless.set(named.name.text, pack);
    if (named && ts.isNamespaceImport(named)) namespaces.set(named.name.text, origin);
    if (pack && named && ts.isNamedImports(named) && !statement.importClause.isTypeOnly) {
      for (const element of named.elements) {
        const part = !element.isTypeOnly && headlessPart(pack, (element.propertyName ?? element.name).text);
        if (part) headlessNamed.set(element.name.text, part);
      }
    }
    if (origin && named && ts.isNamedImports(named)) for (const element of named.elements) origins.set(element.name.text, { origin, name: (element.propertyName ?? element.name).text });
  }
  return { origins, headless, headlessNamed, names, namespaces, rootImport };
}

/** True when something inside the element draws its own button, link or radio, as a hand-made row of choices does. */
function drawsChoices(element) {
  let hit = false;
  const visit = node => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      if (CHOICE_TAGS.has(opening.tagName.getText()) || literal(attributeMap(opening.attributes).get('role')) === 'radio') hit = true;
    }
    if (!hit) ts.forEachChild(node, visit);
  };
  if (ts.isJsxElement(element)) element.children.forEach(visit);
  return hit;
}

function attributeMap(attributes) {
  const map = new Map();
  for (const property of attributes.properties) if (ts.isJsxAttribute(property)) map.set(property.name.getText(), property.initializer ?? true);
  return map;
}
function literal(value) {
  if (value === true || value === undefined) return value;
  if (ts.isStringLiteral(value)) return value.text;
  if (ts.isJsxExpression(value) && value.expression) {
    const expression = value.expression;
    if (ts.isStringLiteralLike(expression)) return expression.text;
    if (expression.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (expression.kind === ts.SyntaxKind.FalseKeyword) return false;
  }
  return null;
}
const truthy = value => value !== undefined && literal(value) !== false;
/** Children that are icons only: elements, with no text and no expression that could print some. */
const iconOnly = node => ts.isJsxSelfClosingElement(node) || node.children.every(child => (ts.isJsxText(child) ? !child.text.trim() : ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child)));
const hasDash = text => /\b(?:dashed|dotted)\b/i.test(text);
const dashClass = token => /^(?:border|outline)(?:-[xytrblse])?-(?:dashed|dotted)$/.test(token.split(/:(?![^[]*\])/).at(-1).replace(/^!|!$/g, ''));

/** Measure one source file; `buttonClasses` holds class names that some JSX puts on a button, label or link. */
export function auditSource(file, text, { buttonClasses = new Set() } = {}) {
  const counts = {};
  const add = (check, by = 1) => { counts[check] = (counts[check] ?? 0) + by; };
  if (EXEMPT.includes(file)) return counts;
  const internal = INTERNALS.includes(file), page = PAGE.test(file);
  if (file.endsWith('.css')) {
    for (const { prop, value, context } of cssDeclarations(text)) {
      const selector = context.filter(part => !part.startsWith('@')).at(-1) ?? '';
      if (!selector || OVERLAY.test(context.join(' '))) continue;
      const parts = selector.split(/,(?![^(]*\))/);
      const classes = part => [...part.matchAll(/\.([\w-]+)/g)].map(match => match[1]);
      const buttonish = parts.some(part => /(?:^|[\s>+~(,])(?:button|label|a)(?=[.:[\s>+~)]|$)/.test(part.trim()) || /\[role=["']?button/.test(part) || classes(part).some(name => isButtonHint(name) || familyOf(name) === 'button' || buttonClasses.has(name)));
      if (/^(?:border|outline)/.test(prop) && hasDash(value) && buttonish) add('dashed-button');
      if (PAGE_SHEET.test(file) && PAINT.test(prop)) {
        const last = parts.map(part => part.trim().split(/\s*[\s>+~]\s*/).at(-1));
        if (last.some(compound => classes(compound).some(familyOf) || /^(?:button|\[role=["']?(?:tab|switch|button))/.test(compound))) add('family-redraw');
      }
    }
    return counts;
  }
  if (!/\.(?:tsx|jsx|ts|js|mjs)$/.test(file)) return counts;
  const kind = /\.[jt]sx$/.test(file) ? ts.ScriptKind.TSX : /\.ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const { origins, headless, headlessNamed, names, namespaces, rootImport } = importOrigins(file, source);
  if (page && rootImport) add('root-import');
  /** A pop-up part this tag names, and where it comes from, or null. */
  const partOf = tag => {
    const origin = origins.get(tag);
    if (origin && ACTION_PARTS.has(origin.name)) return { from: origin.origin, close: origin.name.endsWith('Close') };
    if (headlessNamed.has(tag)) return headlessNamed.get(tag);
    const [space, name, ...rest] = tag.split('.');
    return name && !rest.length && headless.has(space) ? headlessPart(headless.get(space), name, false) : null;
  };
  // `closeX` is set on the one element a Close part draws through `asChild`: an icon-size Button
  // there whose content is icons only is the pop-up's close X, the only action that may stay flat.
  const visit = (node, closeX) => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      const tag = opening.tagName.getText(), attributes = attributeMap(opening.attributes);
      const intrinsic = /^[a-z]/.test(tag), className = attributes.get('className');
      const tokens = className === true ? [] : tokensIn(className);
      const role = literal(attributes.get('role'));
      const origin = origins.get(tag);
      const isButton = origin && ['Button', 'ButtonLink'].includes(origin.name);
      const part = partOf(tag), ownButton = part && !truthy(attributes.get('asChild'));
      const navigationRow = file.startsWith(NAVIGATION_ROWS.folder) && origin?.origin === 'foundation' && NAVIGATION_ROWS.parts.includes(origin.name) && alwaysHolds(className, NAVIGATION_ROWS.token);
      const drawsButton = tokens.some(token => familyOf(token) === 'button') || (className && className !== true && callsNamed(className, 'buttonVariants'));
      if (!internal) {
        if (tag === 'button') add('raw-button');
        else if (intrinsic && !INTERACTIVE.has(tag) && (attributes.has('onClick') || role === 'button')) add('clickable-box');
        else if (!isButton && LINKISH.has(tag) && drawsButton) add('drawn-button');
        if (ownButton && role !== 'combobox') {
          // A headless part draws a native button by hand; the foundation's parts draw the flat
          // look, which only the close X may keep (a label, and icons for children).
          if (part.from !== 'foundation') { if (!(part.from === 'headless' && file.startsWith(FOUNDATION))) add('raw-button'); }
          else if (!(part.close && attributes.has('label') && iconOnly(node)) && !navigationRow) add('flat-action');
        }
        const isCloseX = closeX && origin?.name === 'Button' && literal(attributes.get('size')) === 'icon' && iconOnly(node);
        if (isButton && !isCloseX && literal(attributes.get('variant')) !== 'link') {
          const raised = origin.origin === 'root'
            ? (truthy(attributes.get('raised')) || truthy(attributes.get('chonk'))) && literal(attributes.get('size')) !== 'icon'
            : truthy(attributes.get('raised'));
          if (!raised && !navigationRow) add('flat-action');
        }
        const [space, member] = tag.split('.');
        const spaced = Boolean(member) && namespaces.has(space);
        const imported = spaced ? member : names.get(tag), from = spaced ? namespaces.get(space) : origin?.origin;
        // One tab row: an older part, a Segmented from anywhere but the foundation, or a choice row drawn by hand.
        // A radiogroup that only lists radios is a radio list, not a row.
        if (SECOND_TAB_PARTS.has(imported) || (imported === 'Segmented' && from !== 'foundation') || (page && intrinsic && role === 'radiogroup' && drawsChoices(node))) add('second-tab-row');
        if (page && intrinsic) {
          if (role === 'tab' || role === 'tablist') add('hand-built-tab');
          else if (attributes.has('aria-pressed') || (tag !== 'input' && ['switch', 'radio', 'checkbox'].includes(role))) add('hand-built-toggle');
          const families = new Set(tokens.map(familyOf));
          if (families.has('card')) add('hand-built-card');
          if (families.has('chip')) add('hand-built-chip');
        }
      }
      const dashTarget = tag === 'button' || isButton || ownButton || ['label', 'a', 'Link'].includes(tag) || drawsButton;
      if (dashTarget && (tokens.some(dashClass) || hasDash(stringsIn(attributes.get('style') === true ? undefined : attributes.get('style')).join(' ')))) add('dashed-button');
      const drawsCloseX = part?.close && !ownButton;
      if (ts.isJsxElement(node)) { for (const child of node.children) visit(child, drawsCloseX); }
      ts.forEachChild(opening, child => visit(child, false));
      return;
    }
    ts.forEachChild(node, child => visit(child, closeX));
  };
  visit(source, false);
  return counts;
}

/** Class names that JSX puts on a button, the one Button, a label or a link, so their sheets count as buttons. */
export function buttonClassNames(entries) {
  const names = new Set();
  for (const [file, text] of entries) {
    if (!/\.[jt]sx$/.test(file)) continue;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = node => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = node.tagName.getText();
        if (['button', 'Button', 'ButtonLink', 'label', 'a', 'Link'].includes(tag)) {
          const className = attributeMap(node.attributes).get('className');
          if (className && className !== true) for (const token of tokensIn(className)) if (/^[a-z][\w-]*$/.test(token)) names.add(token);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return names;
}

export function auditEntries(entries) {
  const buttonClasses = buttonClassNames(entries);
  const result = {};
  for (const [file, text] of entries) {
    if (!auditable(file)) continue;
    const counts = auditSource(file, text, { buttonClasses });
    if (Object.keys(counts).length) result[file] = Object.fromEntries(Object.entries(counts).sort());
  }
  return result;
}
export const audit = (root = ROOT) => auditEntries(auditFiles(root).map(file => [file, readFileSync(join(root, file), 'utf8')]));

/** Ratchet mode: every recorded count equals today's count, counts only fall, and strict folders stay at zero. */
export function oneSystemIssues(measured, recorded = {}, accepted = null) {
  const problems = [];
  const strict = recorded.strict ?? [], files = recorded.files ?? {};
  for (const [file, counts] of Object.entries(measured)) for (const [check, count] of Object.entries(counts)) {
    if (!(check in ONE_SYSTEM_CHECKS)) problems.push(`${file}: unregistered one-system check ${check}`);
    const ceiling = strict.some(prefix => file.startsWith(prefix)) ? 0 : files[file]?.[check] ?? 0;
    if (count > ceiling) problems.push(`${file}: ${check} ${count} > ${ceiling}${ceiling ? '' : ' (new and strict files must be clean)'}`);
  }
  for (const [file, counts] of Object.entries(files)) for (const [check, ceiling] of Object.entries(counts)) {
    const count = measured[file]?.[check] ?? 0;
    if (!(check in ONE_SYSTEM_CHECKS)) problems.push(`${RATCHETS}: ${file} records unknown check ${check}`);
    else if (!Number.isSafeInteger(ceiling) || ceiling < 1) problems.push(`${RATCHETS}: ${file} ${check} must be a positive whole number`);
    else if (count < ceiling) problems.push(`${file}: lower the recorded ${check} count to ${count}${count ? '' : ' by removing it'}`);
  }
  if (accepted) {
    for (const prefix of accepted.strict ?? []) if (!strict.includes(prefix)) problems.push(`${RATCHETS}: strict folder ${prefix} cannot be relaxed`);
    for (const [file, counts] of Object.entries(files)) for (const [check, ceiling] of Object.entries(counts)) {
      const before = accepted.files?.[file]?.[check] ?? 0;
      if (ceiling > before) problems.push(`${RATCHETS}: ${file} ${check} cannot grow past ${before}`);
    }
  }
  return problems;
}

/**
 * The accepted one-system section: per check, no more than any anchored copy of the ratchet
 * file allows, and, for a check main's copy does not hold, no more than main's bytes measure.
 */
export function acceptedOneSystem(root = ROOT) {
  const anchors = anchoredCopies(root, RATCHETS);
  const sections = anchors.copies.map(copy => copy.data.oneSystem).filter(section => section && typeof section === 'object');
  const read = (data, check) => byCheck(data.oneSystem?.files)[check] ?? null;
  const measure = base => byCheck(auditEntries(sourcesAt(root, base, ['web', 'packages/ui/src'], auditable)));
  const ceilings = acceptedCeilings(anchors, Object.keys(ONE_SYSTEM_CHECKS), read, measure);
  const files = {};
  for (const [check, counts] of Object.entries(ceilings)) for (const [file, ceiling] of Object.entries(counts)) (files[file] ??= {})[check] = ceiling;
  return { strict: [...new Set(sections.flatMap(section => section.strict ?? []))].sort(), files };
}

export function run(args = process.argv.slice(2), root = ROOT) {
  if (args.some(arg => arg !== '--report')) throw new Error('Use --report to print the counts; the ratchet is never regenerated.');
  const measured = audit(root);
  if (args.includes('--report')) { console.log(JSON.stringify(measured, null, 2)); return 0; }
  const recorded = JSON.parse(readFileSync(join(root, RATCHETS), 'utf8')).oneSystem ?? {};
  const problems = oneSystemIssues(measured, recorded, acceptedOneSystem(root));
  if (problems.length) { console.error(problems.join('\n')); return 1; }
  const totals = {};
  for (const counts of Object.values(measured)) for (const [check, count] of Object.entries(counts)) totals[check] = (totals[check] ?? 0) + count;
  console.log(`One system holds: ${Object.entries(totals).map(([check, count]) => `${check} ${count}`).join(', ') || 'nothing left to migrate'}; counts only fall.`);
  return 0;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = run(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
