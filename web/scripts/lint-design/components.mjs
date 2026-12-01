/**
 * The shared foundation components the `bt-design/*` lint rules point at, one entry each,
 * and the words a rule's message uses to name them.
 * This is the only place that says which plain element, library or recipe class belongs to
 * which component, so a new foundation component joins every rule by adding its entry here.
 *
 * Recipe classes, and where the unknown-class check fires:
 * - A recipe class is a class the shared stylesheets really declare as a component's paint:
 *   every class of web/styles/bt-components.css, and every `ui-` class of web/styles/ui.css.
 *   They are read from those two files, so the list never drifts from the styles.
 * - A `bt-` class is not a recipe because of its prefix alone: page chrome (`bt-shell-*`,
 *   `bt-page-*`, `bt-settings-*`, `bt-board-*`), the motion helpers of bt-motion.css and the
 *   type scale of typography.css share the prefix and belong to no component.
 * - Each entry names its recipe families: the class itself and every class that adds a hyphen
 *   and more to it (`bt-button` owns `bt-button-label`). The longest family wins.
 * - A class is judged only inside a family. Inside one, a recipe class is reported as the
 *   component's paint, and a class no stylesheet of the web app declares at all
 *   (`bt-button-big`) is reported as a made-up name in that component's own space. A class
 *   inside a family that another stylesheet declares (`bt-sheet-bottom` in bt-motion.css) is
 *   motion or layout, not paint, and is let through.
 * - Outside every family nothing is reported, so a bare `ui-made-up` or a page's own
 *   `bt-` class never fails the unknown check.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FOUNDATION_ENTRY } from '../foundation-boundary.mjs';

/**
 * @typedef {object} SharedComponent
 * @property {string} name The export application code uses.
 * @property {string} from Its import path.
 * @property {string} doc Its usage doc: how and when to use it.
 * @property {{ tag: string, type?: string }[]} [native] The plain HTML controls it stands in
 *   for. With a `type`, only that element written with that literal type.
 * @property {string[]} [libraries] The libraries only it may import: it wraps them, or
 *   stands in for them.
 * @property {string[]} [recipes] Its recipe class families.
 * @property {{ prop: string, value: string, names: string[] }} [iconOnly] The prop value that
 *   draws it with no words, so it has to be given a name, and the props that can name it.
 */

/** The repository root: the lint config's base path, and where the shared package lives. */
export const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/** Where the foundation components live, and the doc that says how to use them. */
export const SHARED_HOME = {from:FOUNDATION_ENTRY, doc:'docs/design-system.md'};

/** The source folder behind the foundation entry. */
const FOUNDATION_SOURCE = join(ROOT, 'packages/ui/src/foundation');

/** The stylesheet whose every class is a component recipe, and the one whose `ui-` classes are. */
const RECIPE_SHEETS = [{file:'web/styles/bt-components.css', prefix:'bt-'}, {file:'web/styles/ui.css', prefix:'ui-'}];

const withoutComments = css => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** The `bt-` and `ui-` classes a stylesheet's selectors name. */
export function declaredClasses(css) {
  return new Set([...withoutComments(css).matchAll(/\.((?:bt|ui)-[a-z0-9]+(?:-[a-z0-9]+)*)/g)].map(match => match[1]));
}

/** Every stylesheet of the web app, from the repository root. */
export function webStylesheets(folder = 'web') {
  return readdirSync(join(ROOT, folder), {withFileTypes:true}).flatMap(entry => {
    const file = `${folder}/${entry.name}`;
    if (entry.isDirectory()) return ['node_modules', '.next', 'public'].includes(entry.name) ? [] : webStylesheets(file);
    return entry.name.endsWith('.css') ? [file] : [];
  });
}

/** The recipe classes: what the shared stylesheets declare as component paint. */
export const RECIPE_CLASSES = new Set(
  RECIPE_SHEETS.flatMap(({file, prefix}) => [...declaredClasses(readFileSync(join(ROOT, file), 'utf8'))].filter(name => name.startsWith(prefix))),
);

/** Every `bt-` and `ui-` class any stylesheet of the web app declares. */
export const DECLARED_CLASSES = new Set(webStylesheets().flatMap(file => [...declaredClasses(readFileSync(join(ROOT, file), 'utf8'))]));

/**
 * Recipe families that no component draws, each with its reason. Such a class is written on
 * the plain element it styles, so the rule lets it through; it leaves this list the day a
 * component draws it and joins SHARED_COMPONENTS instead.
 * @type {Record<string, string>}
 */
export const RECIPES_WITHOUT_A_COMPONENT = {
  'bt-directional': 'the direction icon: an arrow or sign in, sign out or send icon that turns to face the reading direction, written on the icon itself',
  'bt-sr-only': 'the hidden label: words only a screen reader reads, written on the element that holds them',
  'ui-chip-input': 'the chip field of the older styles: ui.css gives it a recipe, and no foundation component draws it',
  'ui-kbd': 'the keyboard key of the older styles: ui.css gives it a recipe, and no foundation component draws it',
  'ui-stat-tile': 'the figure tile of the older styles: ui.css gives it a recipe, and no foundation component draws it',
};

const doc = SHARED_HOME.doc;
const from = FOUNDATION_ENTRY;
const BUTTON = {recipes:['bt-button', 'ui-btn', 'ui-chonk'], iconOnly:{prop:'size', value:'icon', names:['aria-label']}};
const IMAGE = ['bt-image', 'ui-image-frame'];
const FIELD = ['bt-field'];

/** @type {SharedComponent[]} */
export const SHARED_COMPONENTS = [
  {name:'Button', from, doc, native:[{tag:'button'}], ...BUTTON},
  {name:'ButtonLink', from, doc, ...BUTTON},
  {name:'Input', from, doc, native:['text', 'email', 'tel', 'password', 'search', 'url', 'number', 'date'].map(type => ({tag:'input', type})), recipes:['bt-input', ...FIELD, 'ui-input']},
  {name:'Textarea', from, doc, native:[{tag:'textarea'}], recipes:['bt-textarea', 'bt-input', ...FIELD, 'ui-textarea']},
  {name:'Label', from, doc, recipes:['bt-field-label', 'ui-label']},
  {name:'Checkbox', from, doc, native:[{tag:'input', type:'checkbox'}], recipes:['bt-check', ...FIELD, 'ui-check']},
  {name:'Radio', from, doc, native:[{tag:'input', type:'radio'}], recipes:['bt-check', ...FIELD, 'ui-check']},
  {name:'Switch', from, doc, native:[{tag:'input', type:'checkbox'}], recipes:['bt-check', ...FIELD, 'ui-check']},
  {name:'Select', from, doc, native:[{tag:'select'}], recipes:['bt-select', 'ui-select']},
  {name:'DropdownMenu', from, doc, libraries:['@radix-ui/react-dropdown-menu'], recipes:['bt-menu', 'bt-popup', 'ui-menu']},
  {name:'Popover', from, doc, libraries:['@radix-ui/react-popover'], recipes:['bt-popover', 'bt-popup', 'ui-popover']},
  {name:'Dialog', from, doc, native:[{tag:'dialog'}], libraries:['@radix-ui/react-dialog'], recipes:['bt-surface', 'ui-dialog']},
  {name:'Sheet', from, doc, libraries:['@radix-ui/react-dialog'], recipes:['bt-surface', 'bt-sheet']},
  {name:'DirectionProvider', from, doc, libraries:['@radix-ui/react-direction']},
  // The foundation draws its own notices in place of the Sonner library.
  {name:'Toaster', from, doc, libraries:['sonner'], recipes:['bt-toast']},
  {name:'toast', from, doc, libraries:['sonner']},
  {name:'Card', from, doc, recipes:['bt-card']},
  {name:'Badge', from, doc, recipes:['bt-badge', 'ui-badge']},
  {name:'StatusBadge', from, doc, recipes:['bt-badge', 'ui-badge']},
  {name:'StatusWord', from, doc, recipes:['bt-status-word']},
  {name:'Facts', from, doc, recipes:['bt-facts', 'bt-fact']},
  {name:'State', from, doc, recipes:['bt-state']},
  {name:'Skeleton', from, doc, recipes:['bt-skeleton', 'ui-skeleton']},
  {name:'RowSkeleton', from, doc, recipes:['bt-row-skeleton']},
  {name:'AnimatedList', from, doc, recipes:['bt-live-list', 'bt-row-grid', 'bt-row-motion']},
  {name:'MiddleTruncate', from, doc, recipes:['bt-middle-truncate']},
  {name:'CopySquare', from, doc, recipes:['bt-copy-square']},
  {name:'NumberFlowStill', from, doc, recipes:['bt-number-flow']},
  {name:'NumberFlowLazy', from, doc, recipes:['bt-number-flow']},
  // The three image components share one frame.
  {name:'ImageFrame', from, doc, native:[{tag:'img'}], recipes:IMAGE},
  {name:'Avatar', from, doc, native:[{tag:'img'}], recipes:['bt-avatar', 'ui-avatar', ...IMAGE]},
  {name:'WatchImage', from, doc, native:[{tag:'img'}], recipes:['bt-media', ...IMAGE]},
  {name:'ScrollRegion', from, doc, recipes:['bt-scroll', 'ui-scroll-box']},
  {name:'Fold', from, doc, recipes:['bt-fold']},
  {name:'GrowingList', from, doc, recipes:['bt-growing-list']},
  {name:'Segmented', from, doc, recipes:['bt-segmented', 'bt-segment']},
  {name:'RangeCalendar', from, doc, recipes:['bt-calendar']},
];

/** The type an element has when none is written: the HTML default. A type that is written but
 *  not visible in the source is never guessed at. */
const DEFAULT_TYPES = {input:'text'};

/**
 * The foundation components to use instead of a plain HTML control, and how to write that
 * control in a message. An element whose `type` is written but not visible is matched only by
 * an entry that asks for no type, so `<input type={kind}>` is never guessed at; an element
 * with no `type` at all has its HTML default.
 * @param {string} tag
 * @param {string | undefined} type The element's literal `type`, when it has one.
 * @param {boolean} [written] Whether the element writes a `type` at all.
 * @returns {{ owners: SharedComponent[], element: string } | null}
 */
export function nativeControl(tag, type, written = true) {
  const actual = type ?? (written ? undefined : DEFAULT_TYPES[tag]);
  const owners = [];
  let element = '';
  for (const component of SHARED_COMPONENTS) {
    const match = component.native?.find(native => native.tag === tag && (native.type === undefined || native.type === actual));
    if (!match) continue;
    owners.push(component);
    element = match.type && type !== undefined ? `<${tag} type="${match.type}">` : `<${tag}>`;
  }
  return owners.length ? {owners, element} : null;
}

/** The foundation components that stand between application code and a library. */
export function libraryOwners(source) {
  return SHARED_COMPONENTS.filter(component => component.libraries?.includes(source));
}

/** Whether a class belongs to a family: the family itself, or the family and a hyphen and more. */
const inFamily = (word, family) => word === family || word.startsWith(`${family}-`);

/**
 * The family a class is named inside, and the components that own it. The longest family
 * wins, so `bt-field-label` is the Label's and never the Input's. Empty when no entry owns
 * the class.
 * @returns {{ family: string, owners: SharedComponent[] }}
 */
export function recipeFamily(word) {
  let family = '';
  let owners = [];
  for (const component of SHARED_COMPONENTS) {
    for (const candidate of component.recipes ?? []) {
      if (!inFamily(word, candidate)) continue;
      if (candidate.length > family.length) {
        family = candidate;
        owners = [component];
      } else if (candidate === family) owners.push(component);
    }
  }
  return {family, owners};
}

/** The components that own a class through its family. */
export const recipeOwners = word => recipeFamily(word).owners;

/** Whether a class belongs to a recipe family that no component draws. */
export function isRecipeWithoutComponent(word) {
  return Object.keys(RECIPES_WITHOUT_A_COMPONENT).some(family => inFamily(word, family));
}

export function resolvedVariable(sourceCode, identifier) {
  for (let scope = sourceCode.getScope(identifier); scope; scope = scope.upper) {
    const reference = scope.references.find(candidate => candidate.identifier === identifier);
    if (reference) return reference.resolved ?? undefined;
  }
  return undefined;
}

const SCRIPT_ENDING = /\.[cm]?[jt]sx?$/;

/**
 * A module name in the one form the foundation components are listed by:
 * `@beirut-time/ui/foundation`. The entry with an `/index` ending or an extension, and a
 * relative path from the importing file into the foundation's own folder, all come to that
 * form; anything else stays as written.
 * @param {string} source the module name as the import writes it
 * @param {string} filename the importing file, absolute or from the working directory
 * @param {string} [cwd] the working directory a relative file name is read from
 */
export function moduleName(source, filename, cwd = process.cwd()) {
  if (source.startsWith('.')) {
    const inside = relative(FOUNDATION_SOURCE, resolve(dirname(resolve(cwd, filename)), source));
    return inside.split(sep)[0] === '..' || isAbsolute(inside) ? source : FOUNDATION_ENTRY;
  }
  if (source === FOUNDATION_ENTRY) return source;
  if (!source.startsWith(FOUNDATION_ENTRY)) return source;
  const rest = source.slice(FOUNDATION_ENTRY.length).replace(SCRIPT_ENDING, '');
  return rest === '' || rest === '/index' ? FOUNDATION_ENTRY : source;
}

/** Resolve a foundation component from the local binding imported from its own module. */
export function sharedComponentBindings(context) {
  const importedFrom = declaration => moduleName(declaration.source.value, context.filename, context.cwd);
  return opening => {
    // `<Ui.Button>` through `import * as Ui from "@beirut-time/ui/foundation"`.
    if (opening.name.type === 'JSXMemberExpression') {
      const {object, property} = opening.name;
      if (object.type !== 'JSXIdentifier' || property.type !== 'JSXIdentifier') return undefined;
      const definition = resolvedVariable(context.sourceCode, object)?.defs.find(candidate => candidate.type === 'ImportBinding');
      const declaration = definition?.parent;
      if (definition?.node.type !== 'ImportNamespaceSpecifier' || declaration?.type !== 'ImportDeclaration' || declaration.importKind === 'type') return undefined;
      return SHARED_COMPONENTS.find(component => component.from === importedFrom(declaration) && component.name === property.name);
    }
    if (opening.name.type !== 'JSXIdentifier' || /^[a-z]/.test(opening.name.name)) return undefined;
    const definition = resolvedVariable(context.sourceCode, opening.name)?.defs.find(candidate => candidate.type === 'ImportBinding');
    const specifier = definition?.node;
    const declaration = definition?.parent;
    if (!specifier || declaration?.type !== 'ImportDeclaration' || declaration.importKind === 'type' || specifier.importKind === 'type') return undefined;
    const components = SHARED_COMPONENTS.filter(component => component.from === importedFrom(declaration));
    if (specifier.type === 'ImportDefaultSpecifier') return components.length === 1 ? components[0] : undefined;
    if (specifier.type !== 'ImportSpecifier') return undefined;
    const imported = specifier.imported.name ?? specifier.imported.value;
    return imported === 'default' && components.length === 1 ? components[0] : components.find(component => component.name === imported);
  };
}

/** "a", "a or b", "a, b or c". */
const either = parts => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} or ${parts.at(-1)}`);

/**
 * The two parts every message shares: the components to use with their import path, and
 * their usage docs. Kept here so every rule names a component the same way.
 * @param {SharedComponent[]} owners
 * @returns {{ use: string, docs: string }}
 */
export function named(owners) {
  return {
    use: either(owners.map(component => `\`${component.name}\` from "${component.from}"`)),
    docs: [...new Set(owners.map(component => component.doc))].join(', '),
  };
}
