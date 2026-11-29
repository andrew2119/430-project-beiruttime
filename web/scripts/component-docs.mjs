import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { acceptedCeilings, anchoredCopies, sourcesAt } from './lint-design/anchors.mjs';

/**
 * Usage docs for the shared foundation. Every module that the foundation's index re-exports a value
 * from is public and has a doc beside it (button.tsx has button.md) saying what it is, when to use it,
 * when not to, and how. A doc cannot drift from its module: its Props section is written from the
 * types, and every example in it is compiled against the real package. Until a module has its doc it
 * sits on the undocumented list in the ratchet file, and that list only shrinks.
 *
 *   pnpm --dir web docs:components              check; exits 1 and lists what is wrong
 *   pnpm --dir web docs:components -- --write   rewrite the generated parts of existing docs, then check
 */
export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const FOLDER = 'packages/ui/src/foundation';
export const PACKAGE = '@beirut-time/ui/foundation';
export const RATCHETS = 'web/scripts/lint-design/ratchets.json';
/** A usage doc's sections, exactly these and in this order. */
export const SECTIONS = Object.freeze(['When to use', 'When not to use', 'How to use', 'Props', 'Rules']);
export const WRITE_HINT = 'Run: pnpm --dir web docs:components -- --write';

const ENTRY = 'index.ts';
const INDEX_FILE = 'README.md';
/** The package has no compiler settings of its own: the web app's type check is the one that reads it. */
const CONFIG = 'web/tsconfig.json';
const PROPS_START = '<!-- props:start -->';
const PROPS_END = '<!-- props:end -->';
const INDEX_START = '<!-- index:start -->';
const INDEX_END = '<!-- index:end -->';
const GENERATED = '<!-- Written from the code by `pnpm --dir web docs:components -- --write`. Do not edit by hand. -->';

const isSource = name => /\.tsx?$/.test(name) && !/\.(?:test|spec)\./.test(name) && !/\.d\.ts$/.test(name);
const isDoc = name => name.endsWith('.md') && !name.includes('/') && name !== INDEX_FILE;
const stem = name => name.replace(/\.[^.]+$/, '');
const inFolder = name => `${FOLDER}/${name}`;
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The real foundation folder: each script and doc by its name inside the folder. */
function readFolder(root) {
  const files = new Map();
  const walk = folder => {
    for (const entry of readdirSync(join(root, FOLDER, folder), { withFileTypes: true })) {
      const name = folder ? `${folder}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(name);
      else if (/\.(?:tsx?|md)$/.test(name)) files.set(name, readFileSync(join(root, FOLDER, name), 'utf8'));
    }
  };
  walk('');
  return files;
}

/**
 * The public modules: each file the index re-exports a value from, with the names it is reached by.
 * A file the index re-exports only types from belongs to the component that uses those types.
 * @param {string | undefined} indexText the index's source
 * @param {Set<string>} names every file in the folder, by its name inside the folder
 * @returns {Map<string, { file: string, names: Map<string, string>, everything: boolean }>}
 *   each public file with its public names (each mapped to its name inside the file)
 */
export function publicModules(indexText, names) {
  const modules = new Map();
  if (indexText === undefined) return modules;
  const tree = ts.createSourceFile(ENTRY, indexText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const fileOf = specifier => {
    if (!specifier.startsWith('./')) return null;
    const base = posix.normalize(specifier.slice(2));
    return [`${base}.tsx`, `${base}.ts`, `${base}/index.tsx`, `${base}/index.ts`, base].find(name => names.has(name) && isSource(name)) ?? null;
  };
  for (const statement of tree.statements) {
    if (!ts.isExportDeclaration(statement) || !statement.moduleSpecifier || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const file = fileOf(statement.moduleSpecifier.text);
    if (!file) continue;
    const entry = modules.get(file) ?? { file, names: new Map(), everything: false, value: false };
    modules.set(file, entry);
    const clause = statement.exportClause;
    if (!clause || ts.isNamespaceExport(clause)) {
      if (clause) entry.names.set(clause.name.text, '*');
      else entry.everything = true;
      entry.value ||= !statement.isTypeOnly;
      continue;
    }
    for (const element of clause.elements) {
      entry.names.set(element.name.text, (element.propertyName ?? element.name).text);
      entry.value ||= !statement.isTypeOnly && !element.isTypeOnly;
    }
  }
  return new Map([...modules].filter(([, entry]) => entry.value).map(([file, { names: reached, everything }]) => [file, { file, names: reached, everything }]));
}

/** Every name a script exports, a default export as "default". */
function exportedNames(name, text) {
  const tree = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, name.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const names = new Set();
  for (const statement of tree.statements) {
    const modifiers = ts.canHaveModifiers(statement) ? (ts.getModifiers(statement) ?? []) : [];
    if (modifiers.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
      if (modifiers.some(modifier => modifier.kind === ts.SyntaxKind.DefaultKeyword)) names.add('default');
      else if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) if (ts.isIdentifier(declaration.name)) names.add(declaration.name.text);
      } else if (statement.name) names.add(statement.name.text);
    }
    if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const element of statement.exportClause.elements) names.add(element.name.text);
    }
    if (ts.isExportAssignment(statement)) names.add('default');
  }
  return names;
}

/**
 * A usage doc read into its parts. Headings inside a code fence are code, not headings, and every
 * line number is the line in the doc (1-based). Every tsx fence is an example, wherever it sits.
 */
export function parseDoc(markdown) {
  const lines = markdown.split('\n');
  const title = /^# (.+)$/.exec(lines[0] ?? '')?.[1].trim() ?? null;
  const head = [];
  const sections = [];
  const examples = [];
  const markupProblems = [];
  let fence = null;
  lines.forEach((line, index) => {
    const section = sections.at(-1);
    if (fence) {
      if (line === '```') {
        examples.push({ code: fence.code.join('\n'), line: fence.line, heading: section?.heading ?? null });
        fence = null;
      } else fence.code.push(line);
      section?.body.push(line);
      return;
    }
    const opening = /^```tsx *$/.test(line);
    if (opening) fence = { line: index + 1, code: [] };
    else if (/^ {0,3}(?:`{3,}|~{3,})/.test(line)) markupProblems.push({ line: index + 1, message: 'only an exact ```tsx opener and exact ``` closer are allowed' });
    else if (/^(?: {4,}|\t).*\S/.test(line)) markupProblems.push({ line: index + 1, message: 'indented code blocks are not allowed; use an exact ```tsx fence' });
    else if (/<\/?(?:pre|code)(?=\s|\/?>)/i.test(line)) markupProblems.push({ line: index + 1, message: 'raw HTML pre and code tags are not allowed; use an exact ```tsx fence' });
    if (!opening && /^## /.test(line)) sections.push({ heading: line.slice(3).trim(), line: index + 1, body: [] });
    else if (section) section.body.push(line);
    else if (index > 0) head.push(line);
  });
  if (fence) markupProblems.push({ line: fence.line, message: 'the ```tsx fence opened here is not closed with an exact ``` line' });
  const bullet = label => head.map(line => new RegExp(`^- ${label}: (.+)$`).exec(line)?.[1].trim()).find(Boolean) ?? null;
  const statement = /^`(.+)`$/.exec(bullet('Import') ?? '')?.[1] ?? null;
  const named = /^import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+(['"])([^'"]+)\2;?$/.exec(statement ?? '');
  const firstBullet = head.findIndex(line => /^- /.test(line));
  const lead = (firstBullet < 0 ? head : head.slice(0, firstBullet)).filter(line => line.trim());
  return {
    text: markdown,
    title,
    lead,
    source: /^`([^`]+)`$/.exec(bullet('Source') ?? '')?.[1] ?? null,
    import: named
      ? { module: named[3], names: named[1].split(',').map(name => name.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]).filter(Boolean) }
      : null,
    sections,
    examples,
    markupProblems,
  };
}

/** A file of the repository named in a doc, from the repository root. */
const NAMED_FILE = /`((?:web|packages|docs|contracts|services|scripts|tests|infra|demo)\/[^`\s]+)`/g;
const FOLDER_DOC = new RegExp(`${escape(FOLDER)}/[\\w./-]+\\.md`, 'g');

/**
 * What is wrong with one usage doc, given the module it documents and what exists.
 * @param {ReturnType<typeof parseDoc>} doc
 * @param {string} docPath the doc from the repository root
 * @param {{ source: string, names: Set<string>, docs: Set<string>, exists?: (path: string) => boolean }} facts
 *   the module from the repository root, the names the package reaches it by, every doc of the
 *   folder from the repository root, and whether a file of the repository exists
 * @returns {string[]}
 */
export function docProblems(doc, docPath, { source, names, docs, exists = () => true }) {
  const problems = doc.markupProblems.map(({ line, message }) => `${docPath}:${line}: ${message}`);
  const say = message => problems.push(`${docPath}: ${message}`);
  if (!doc.title) say('the first line must be the title: # <a name the package exports from the module>');
  else if (!names.has(doc.title)) say(`the title must be a name ${PACKAGE} exports from ${source} (one of ${[...names].join(', ')}), found: ${doc.title}`);
  if (!doc.lead.length) say('say what the module is in a short paragraph under the title');
  if (doc.source !== source) say(`the Source line must be: - Source: \`${source}\``);
  if (doc.import?.module !== PACKAGE) say(`the Import line must be a named import from "${PACKAGE}"`);
  else for (const name of doc.import.names) if (!names.has(name)) say(`the Import line names ${name}, which ${PACKAGE} does not export from ${source}`);
  if (doc.sections.map(section => section.heading).join('\n') !== SECTIONS.join('\n')) say(`sections must be exactly, in this order: ${SECTIONS.join(', ')}`);
  else {
    const body = heading => doc.sections.find(section => section.heading === heading).body;
    for (const heading of ['When to use', 'When not to use', 'Rules']) if (!body(heading).some(line => /^- \S/.test(line))) say(`"${heading}" needs at least one bullet`);
    if (!doc.examples.some(example => example.heading === 'How to use')) say('"How to use" needs at least one ```tsx example');
    const props = body('Props').join('\n');
    if (!(props.includes(PROPS_START) && props.indexOf(PROPS_END) > props.indexOf(PROPS_START))) say(`"Props" needs the two markers ${PROPS_START} and ${PROPS_END}`);
  }
  for (const target of new Set(doc.text.match(FOLDER_DOC) ?? [])) if (!docs.has(target)) say(`points at ${target}, which does not exist`);
  // What a doc names must exist, so a moved or deleted file takes its mentions with it.
  for (const named of new Set([...doc.text.matchAll(NAMED_FILE)].map(([, path]) => path))) {
    if (/[*<>{}]/.test(named) || (named.startsWith(`${FOLDER}/`) && named.endsWith('.md'))) continue;
    if (/:\d+(?:-\d+)?$/.test(named)) say(`names ${named} with a line number; name the file alone, a line number goes stale`);
    else if (!exists(named)) say(`names ${named}, which does not exist`);
  }
  doc.text.split('\n').forEach((line, index) => {
    if (line.includes('\u2014')) problems.push(`${docPath}:${index + 1}: use a plain hyphen or a new sentence, not the long dash`);
  });
  return problems;
}

// Files outside the foundation folder (the language's own libraries, the packages' types) as already
// read, so a second check in the same process does not read and parse them again.
const readOutside = new Map();

/**
 * The type checker's view of a foundation folder: the given scripts in place of the real folder's,
 * plus extra files that exist only for this check (the docs' examples), under the web app's
 * compiler settings, with the package's public path pointing at the folder's index.
 * @param {Map<string, string>} folder each script by its name inside the folder
 * @param {Map<string, string>} extra more scripts by the same kind of name
 * @param {string} root the repository root
 */
function project(folder, extra, root) {
  const { config, error } = ts.readConfigFile(join(root, CONFIG), ts.sys.readFile);
  if (error) throw new Error(`${CONFIG}: ${ts.flattenDiagnosticMessageText(error.messageText, ' ')}`);
  // Only the settings are wanted here, so the config's own file search is skipped.
  const { options } = ts.parseJsonConfigFileContent(config, { ...ts.sys, readDirectory: () => [] }, resolve(root, posix.dirname(CONFIG)));
  const home = resolve(root, FOLDER);
  Object.assign(options, {
    noEmit: true, incremental: false, composite: false, tsBuildInfoFile: undefined,
    paths: { ...options.paths, [PACKAGE]: [join(home, ENTRY)] }, pathsBasePath: options.pathsBasePath ?? resolve(root),
  });
  const given = new Map([...folder, ...extra].filter(([name]) => isSource(name)).map(([name, text]) => [resolve(home, name), text]));
  const inside = path => path.startsWith(`${home}/`) && isSource(path);
  const host = ts.createCompilerHost(options, true);
  const { fileExists, readFile, getSourceFile } = host;
  // Inside the folder the given scripts are the whole truth; everywhere else the disk is.
  host.fileExists = path => (inside(path) ? given.has(path) : fileExists(path));
  host.readFile = path => (inside(path) ? given.get(path) : readFile(path));
  host.getSourceFile = (path, languageVersion, ...rest) => {
    if (inside(path)) return given.has(path) ? ts.createSourceFile(path, given.get(path), languageVersion, true) : undefined;
    if (!readOutside.has(path)) readOutside.set(path, getSourceFile(path, languageVersion, ...rest));
    return readOutside.get(path);
  };
  const program = ts.createProgram({ rootNames: [...given.keys()], options, host });
  return { program, checker: program.getTypeChecker(), file: name => program.getSourceFile(resolve(home, name)) };
}

/** Whether an example uses, outside a type, a value it imports from the package that `target` declares. */
function usesModuleValue(file, checker, target) {
  const imported = new Set();
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || statement.moduleSpecifier.text !== PACKAGE) continue;
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly) continue;
    if (clause.name) imported.add(checker.getSymbolAtLocation(clause.name));
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) imported.add(checker.getSymbolAtLocation(bindings.name));
    else if (bindings) for (const element of bindings.elements) if (!element.isTypeOnly) imported.add(checker.getSymbolAtLocation(element.name));
  }
  imported.delete(undefined);
  const declaredInTarget = symbol => {
    const real = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    return Boolean(real && real.flags & ts.SymbolFlags.Value && (real.declarations ?? []).some(declaration => declaration.getSourceFile() === target));
  };
  const inType = node => {
    for (let current = node.parent; current; current = current.parent) if (ts.isTypeNode(current)) return true;
    return false;
  };
  let used = false;
  const visit = node => {
    if (used) return;
    if (ts.isIdentifier(node) && !inType(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      if (imported.has(symbol)) {
        const { parent } = node;
        const member = ts.isPropertyAccessExpression(parent) && parent.expression === node ? checker.getSymbolAtLocation(parent.name) : null;
        if (declaredInTarget(member ?? symbol)) used = true;
      }
    }
    ts.forEachChild(node, visit);
  };
  for (const statement of file.statements) if (!ts.isImportDeclaration(statement)) visit(statement);
  return used;
}

/** Every TypeScript suppression directive in a script's comments, by its line in the script. */
function suppressionDirectives(file) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.JSX, file.text);
  const directives = [];
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    if (token !== ts.SyntaxKind.SingleLineCommentTrivia && token !== ts.SyntaxKind.MultiLineCommentTrivia) continue;
    for (const match of scanner.getTokenText().matchAll(/@ts-(expect-error|ignore|nocheck)\b/g)) {
      directives.push({ name: match[1], line: file.getLineAndCharacterOfPosition(scanner.getTokenStart() + match.index).line + 1 });
    }
  }
  return directives;
}

const FULL = ts.TypeFormatFlags.NoTruncation;
/** The package a file belongs to, or null for the repository's own code. */
const packageOf = fileName => /.*\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(fileName)?.[1] ?? null;
/**
 * Type text as any machine would write it: where the compiler names a file by its full path, a
 * package is named by its name and a file of the repository from the repository root.
 */
const portable = (text, root) =>
  text.replace(/import\("([^"]+)"\)/g, (whole, path) => {
    const home = packageOf(`${path}/`);
    if (home) return `import("${home}")`;
    const base = resolve(root);
    const full = resolve(path);
    return `import("${full.startsWith(`${base}/`) ? full.slice(base.length + 1) : basename(full)}")`;
  });
const prose = text => text.replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|');

/** Where a component's other props come from, in words: the element it draws, the library part it wraps. */
function inheritedLine(inherited, hasOwn) {
  const parts = inherited.filter(home => home !== '@types/react');
  const from = [
    ...(parts.length ? [`the props of the library part it wraps (${parts.map(home => `\`${home}\``).join(', ')})`] : []),
    ...(inherited.includes('@types/react') ? ['every standard attribute of the HTML element it draws'] : []),
  ];
  return `${hasOwn ? 'It also takes' : 'It takes'} ${from.join(' and ')}.`;
}

/** `(x) | undefined` and a lone wrapping pair of brackets come off an optional prop's type. */
function optionalType(text) {
  const bare = text.replace(/ \| undefined$/, '');
  if (!bare.startsWith('(') || !bare.endsWith(')')) return bare;
  let depth = 0;
  for (let at = 0; at < bare.length; at += 1) {
    if (bare[at] === '(') depth += 1;
    else if (bare[at] === ')' && (depth -= 1) === 0 && at < bare.length - 1) return bare;
  }
  return bare.slice(1, -1);
}

/** The defaults a component gives its props in its own signature (`size = "md"`). */
function signatureDefaults(symbol) {
  const defaults = new Map();
  const declaration = symbol.valueDeclaration;
  const fn = declaration && ts.isVariableDeclaration(declaration) ? declaration.initializer : declaration;
  const pattern = fn && ts.isFunctionLike(fn) ? fn.parameters[0]?.name : null;
  if (pattern && ts.isObjectBindingPattern(pattern)) {
    for (const element of pattern.elements) {
      const key = element.propertyName ?? element.name;
      if (element.initializer && (ts.isIdentifier(key) || ts.isStringLiteral(key))) defaults.set(key.text, element.initializer.getText());
    }
  }
  return defaults;
}

/** A component's own props as table rows, and the packages the rest of its props come from. */
function componentProps(checker, file, symbol, signature) {
  const parameter = signature.getParameters()[0];
  if (!parameter) return { rows: [], inherited: [] };
  const rows = new Map();
  const inherited = new Set();
  const type = checker.getTypeOfSymbolAtLocation(parameter, file);
  const shapes = type.isUnion() ? type.types : [type];
  const defaults = signatureDefaults(symbol);
  for (const shape of shapes) {
    for (const prop of checker.getPropertiesOfType(shape)) {
      const homes = (prop.declarations ?? []).map(declaration => packageOf(declaration.getSourceFile().fileName));
      if (homes.length && homes.every(Boolean)) {
        for (const home of homes) inherited.add(home);
        continue;
      }
      const optional = Boolean(prop.flags & ts.SymbolFlags.Optional);
      const text = checker.typeToString(checker.getTypeOfSymbolAtLocation(prop, file), file, FULL);
      const row = rows.get(prop.name) ?? { name: prop.name, types: [], optional: false, everywhere: 0, note: '' };
      row.types.push(optional ? optionalType(text) : text);
      row.optional ||= optional;
      row.everywhere += 1;
      row.note ||= ts.displayPartsToString(prop.getDocumentationComment(checker));
      rows.set(prop.name, row);
    }
  }
  return {
    // A prop only some shapes of the props carry is optional across the whole.
    rows: [...rows.values()].map(row => ({ ...row, optional: row.optional || row.everywhere < shapes.length, type: [...new Set(row.types)].join(' | '), fallback: defaults.get(row.name) ?? '' })),
    inherited: [...inherited].sort(),
  };
}

/** The labels a module's export is reached by through the package: none when the index keeps it inside. */
const publicLabels = (entry, name) => (entry.everything ? [name] : [...entry.names].filter(([, inside]) => inside === name).map(([label]) => label));

function writeProps({ checker, file: fileOf }, name, entry, root) {
  const file = fileOf(name);
  const fileSymbol = file && checker.getSymbolAtLocation(file);
  const out = [GENERATED];
  const code = text => `\`${portable(text, root).replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|')}\``;
  if (!fileSymbol) return [...out, '', 'This module exports nothing.'].join('\n');
  const rest = [];
  const types = [];
  for (const exported of checker.getExportsOfModule(fileSymbol)) {
    const symbol = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
    for (const label of publicLabels(entry, exported.name)) {
      if (!(symbol.flags & ts.SymbolFlags.Value)) {
        types.push(label);
        continue;
      }
      const type = checker.getTypeOfSymbolAtLocation(symbol, file);
      const [signature] = type.getCallSignatures();
      if (signature && /^[A-Z]/.test(label)) {
        const { rows, inherited } = componentProps(checker, file, symbol, signature);
        out.push('', `### \`${label}\``, '');
        if (rows.length) {
          out.push('| Prop | Type | Default | What it is for |', '| --- | --- | --- | --- |');
          for (const row of rows) out.push(`| \`${row.name}\`${row.optional ? '' : ' (required)'} | ${code(row.type)} | ${row.fallback ? code(row.fallback) : ''} | ${prose(row.note)} |`);
        } else out.push('No props of its own.');
        if (inherited.length) out.push('', inheritedLine(inherited, rows.length > 0));
        // A prop's type is written whole, so every allowed value shows; a helper's signature and a
        // constant take the compiler's shortened form, since an inferred type can run to hundreds of
        // characters of library internals.
      } else if (signature) rest.push(`- ${code(`${label}${checker.signatureToString(signature, file)}`)}`);
      else rest.push(`- \`${label}\`: ${code(checker.typeToString(type, file))}`);
    }
  }
  if (types.length) rest.push(`- Types: ${types.map(type => `\`${type}\``).join(', ')}`);
  if (rest.length) out.push('', '### Other exports', '', ...rest);
  return out.join('\n');
}

/**
 * The Props section of one public module, written from its types: each component with its own
 * props (type, default, the comment on the prop), the hooks and helpers with their signatures, and
 * the constants and types by name. Only what the package exports is listed.
 * @param {Map<string, string>} folder the foundation folder, each script by its name inside it
 * @param {string} name the module inside the folder
 */
export function propsSection(folder, name, root = ROOT) {
  const entry = publicModules(folder.get(ENTRY), new Set(folder.keys())).get(name) ?? { names: new Map(), everything: false };
  return writeProps(project(folder, new Map(), root), name, entry, root);
}

/** A doc's text with its generated block replaced, or null when it has no such block. */
function withBlock(text, start, end, block) {
  const from = text.indexOf(start);
  const to = text.indexOf(end);
  if (from < 0 || to < from) return null;
  return `${text.slice(0, from + start.length)}\n${block}\n${text.slice(to)}`;
}

/** The index of every documented module: its name, what it is for, its doc. */
function indexTable(docs) {
  const rows = [...docs]
    .map(([name, doc]) => ({ name, title: doc.title ?? stem(name), lead: doc.lead[0] ?? '' }))
    .sort((a, b) => a.title.localeCompare(b.title, 'en') || a.name.localeCompare(b.name, 'en'));
  return [GENERATED, '', '| Component | What it is for |', '| --- | --- |', ...rows.map(row => `| [\`${row.title}\`](${row.name}) | ${prose(row.lead)} |`)].join('\n');
}

/** The undocumented list as recorded in the working tree. */
export function recordedUndocumented(root = ROOT) {
  const path = join(root, RATCHETS);
  if (!existsSync(path)) return [];
  return JSON.parse(readFileSync(path, 'utf8')).componentDocs?.undocumented ?? [];
}

/**
 * The longest the undocumented list may be: no entry that any anchored copy of the ratchet file
 * leaves off, and, before main's copy holds the list, no module that was not public at main.
 */
export function acceptedUndocumented(root = ROOT) {
  const read = data => Array.isArray(data.componentDocs?.undocumented) ? Object.fromEntries(data.componentDocs.undocumented.map(entry => [entry, 1])) : null;
  const measure = base => {
    const folder = new Map(sourcesAt(root, base, [`${FOLDER}/`]).map(([path, text]) => [path.slice(FOLDER.length + 1), text]));
    if (!folder.has(ENTRY)) return { undocumented: {} };
    // Main's debt: the public modules main had with no doc beside them.
    const missing = [...publicModules(folder.get(ENTRY), new Set(folder.keys())).keys()].filter(name => !folder.has(`${stem(name)}.md`));
    return { undocumented: Object.fromEntries(missing.map(name => [inFolder(name), 1])) };
  };
  return Object.keys(acceptedCeilings(anchoredCopies(root, RATCHETS), ['undocumented'], read, measure).undocumented).sort();
}

/**
 * What is wrong between the public modules, their docs and the undocumented list.
 * @param {{ publics: string[], documented: Set<string>, undocumented: unknown, accepted?: string[] | null }} facts
 *   every module from the repository root, those with a doc, the recorded list and its anchored bound
 */
export function undocumentedIssues({ publics, documented, undocumented, accepted = null }) {
  if (!Array.isArray(undocumented) || undocumented.some(entry => typeof entry !== 'string')) return [`${RATCHETS}: componentDocs.undocumented must be a list of module paths`];
  const problems = [];
  const listed = new Set();
  for (const entry of undocumented) {
    if (listed.has(entry)) {
      problems.push(`${RATCHETS}: ${entry} is on the undocumented list twice`);
      continue;
    }
    listed.add(entry);
    if (!publics.includes(entry)) problems.push(`${RATCHETS}: remove ${entry} from the undocumented list; ${inFolder(ENTRY)} does not re-export a value from it`);
    else if (documented.has(entry)) problems.push(`${RATCHETS}: remove ${entry} from the undocumented list; it has its usage doc now`);
    if (accepted && !accepted.includes(entry)) problems.push(`${RATCHETS}: the undocumented list cannot grow; ${entry} is not on the accepted list, so give it a usage doc instead`);
  }
  for (const entry of publics) {
    if (documented.has(entry) || listed.has(entry)) continue;
    problems.push(`${entry}: no usage doc. Add ${entry.replace(/\.tsx?$/, '.md')} beside it with the sections ${SECTIONS.join(', ')}, then fill its Props. ${WRITE_HINT}`);
  }
  return problems;
}

/**
 * Check a foundation folder: every public module documented or on the undocumented list, every doc
 * in shape, its Props section current, its examples compiling, and the index current.
 * @param {object} [options]
 * @param {string} [options.root] the repository root
 * @param {Map<string, string>} [options.only] a whole made-up folder to check in place of the real one
 * @param {boolean | 'memory'} [options.write] rewrite the generated parts of existing docs first: on
 *   disk, or only in the `written` map that comes back
 * @param {unknown} [options.undocumented] the undocumented list; the recorded one by default, or none
 *   for a made-up folder
 * @param {string[] | null} [options.accepted] the list's bound; the anchored one by default, or none
 *   for a made-up folder
 * @returns {{ problems: string[], written: Map<string, string> }}
 */
export function checkTree({ root = ROOT, only, write = false, undocumented, accepted } = {}) {
  const folder = new Map(only ?? readFolder(root));
  const names = new Set(folder.keys());
  const problems = [];
  const written = new Map();
  const publics = publicModules(folder.get(ENTRY), names);
  const docNames = [...names].filter(isDoc).sort();
  const docs = new Map(docNames.map(name => [name, parseDoc(folder.get(name))]));
  const sourceOf = docName => [`${stem(docName)}.tsx`, `${stem(docName)}.ts`].find(name => names.has(name)) ?? null;

  // A doc sits beside the public module it documents; an internal module needs none.
  const documented = [];
  for (const docName of docNames) {
    const source = sourceOf(docName);
    if (!source) problems.push(`${inFolder(docName)}: documents no source file (expected ${inFolder(stem(docName))}.tsx or .ts)`);
    else if (!publics.has(source)) problems.push(`${inFolder(docName)}: documents ${inFolder(source)}, which ${inFolder(ENTRY)} does not re-export a value from; an internal module needs no usage doc`);
    else documented.push(docName);
  }
  problems.push(...undocumentedIssues({
    publics: [...publics.keys()].sort().map(inFolder),
    documented: new Set(documented.map(docName => inFolder(sourceOf(docName)))),
    undocumented: undocumented ?? (only ? [] : recordedUndocumented(root)),
    accepted: accepted !== undefined ? accepted : only ? null : acceptedUndocumented(root),
  }));
  if (!documented.length) return { problems, written };

  // Each doc's shape, then its generated part and its examples against the real types.
  const examples = new Map(documented.flatMap(docName => docs.get(docName).examples.map((example, index) => [`__usage__/${stem(docName)}.${index + 1}.tsx`, { docName, ...example }])));
  const checked = project(folder, new Map([...examples].map(([name, example]) => [name, example.code])), root);
  const known = new Set([...names].filter(name => name.endsWith('.md')).map(inFolder));
  // A file inside the folder is whatever the checked folder holds; a made-up folder has nothing on disk.
  const exists = path => (path.startsWith(`${FOLDER}/`) ? names.has(path.slice(FOLDER.length + 1)) || (!only && existsSync(join(root, path))) : existsSync(join(root, path)));
  for (const docName of documented) {
    const source = sourceOf(docName);
    const entry = publics.get(source);
    const reached = new Set([...entry.names.keys(), ...(entry.everything ? exportedNames(source, folder.get(source)) : [])]);
    let doc = docs.get(docName);
    problems.push(...docProblems(doc, inFolder(docName), { source: inFolder(source), names: reached, docs: known, exists }));
    const current = withBlock(doc.text, PROPS_START, PROPS_END, writeProps(checked, source, entry, root));
    if (current !== null && current !== doc.text) {
      if (write) {
        written.set(docName, current);
        doc = parseDoc(current);
        docs.set(docName, doc);
      } else problems.push(`${inFolder(docName)}: the Props section is out of date with ${inFolder(source)}. ${WRITE_HINT}`);
    }
  }
  for (const [name, { docName, line }] of examples) {
    const file = checked.file(name);
    const source = sourceOf(docName);
    if (!usesModuleValue(file, checked.checker, checked.file(source))) {
      problems.push(`${inFolder(docName)}:${line}: the example does not use a value of ${inFolder(source)} imported from "${PACKAGE}", so it does not show the module in use`);
    }
    for (const directive of suppressionDirectives(file)) problems.push(`${inFolder(docName)}:${line + directive.line}: @ts-${directive.name} is not allowed in a usage doc example`);
    for (const diagnostic of [...checked.program.getSyntacticDiagnostics(file), ...checked.program.getSemanticDiagnostics(file)]) {
      const at = diagnostic.start === undefined ? 0 : file.getLineAndCharacterOfPosition(diagnostic.start).line + 1;
      problems.push(`${inFolder(docName)}:${line + at}: the example does not compile: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`);
    }
  }

  // Once a doc exists, the index lists every documented module.
  const index = folder.get(INDEX_FILE);
  const table = index === undefined ? null : withBlock(index, INDEX_START, INDEX_END, indexTable(new Map(documented.map(name => [name, docs.get(name)]))));
  if (index === undefined) problems.push(`${inFolder(INDEX_FILE)}: the index of usage docs is missing; add it with a title and the two markers ${INDEX_START} and ${INDEX_END}`);
  else if (table === null) problems.push(`${inFolder(INDEX_FILE)}: the index needs the two markers ${INDEX_START} and ${INDEX_END}`);
  else if (table !== index) {
    if (write) written.set(INDEX_FILE, table);
    else problems.push(`${inFolder(INDEX_FILE)}: the index of usage docs is out of date. ${WRITE_HINT}`);
  }

  // A made-up folder is never written to disk.
  if (write === true && !only) for (const [name, text] of written) writeFileSync(join(root, FOLDER, name), text);
  return { problems, written };
}

/** Every problem with the real folder's usage docs, for the shared UI rules check. */
export const componentDocsIssues = (root = ROOT) => checkTree({ root }).problems;

export function run(args = process.argv.slice(2), root = ROOT) {
  const options = args.filter(arg => arg !== '--');
  if (options.some(arg => arg !== '--write')) throw new Error('Use --write to rewrite the generated parts of the existing docs; with no option the docs are only checked.');
  const { problems, written } = checkTree({ root, write: options.includes('--write') });
  for (const name of written.keys()) console.log(`rewrote ${inFolder(name)}`);
  if (problems.length) {
    console.error(problems.join('\n'));
    return 1;
  }
  console.log('Every public foundation module has a current usage doc or is on the undocumented list.');
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = run(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
