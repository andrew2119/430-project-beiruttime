import { libraryOwners, named, resolvedVariable } from '../components.mjs';
import { fixedText, unwrap } from '../jsx.mjs';

/** Whether every name an import or re-export brings is marked `type`: nothing of the
 *  library then runs, so it is no way around the foundation component. */
const onlyTypes = (kind, specifiers, specifierKind) =>
  kind === 'type' || (specifiers.length > 0 && specifiers.every(specifier => specifier[specifierKind] === 'type'));

/**
 * `bt-design/no-wrapped-import` (rulebook BT-UI-68): application code importing a library
 * that a foundation component wraps or stands in for. A second copy of the wrapping is where
 * the dialogs, menus and notices start to differ from one another.
 * @type {import("eslint").Rule.RuleModule}
 */
export const noWrappedImport = {
  meta: {
    type: 'problem',
    docs: {description: 'Import the foundation component, never the library it stands in for.'},
    schema: [],
    messages: {wrapped: 'Use {{use}} instead of importing "{{library}}". How and when: {{docs}}'},
  },
  create(context) {
    // A type-only wrapper around the name (`import("sonner" as string)`) loads the same library.
    const check = source => {
      const library = fixedText(unwrap(source));
      const owners = library === undefined ? [] : libraryOwners(library);
      if (owners.length) context.report({node: source, messageId: 'wrapped', data: {...named(owners), library}});
    };
    return {
      ImportDeclaration(node) {
        if (!onlyTypes(node.importKind, node.specifiers, 'importKind')) check(node.source);
      },
      // `import("sonner")`: the lazy way to load the same library.
      ImportExpression(node) {
        check(node.source);
      },
      CallExpression(node) {
        const callee = unwrap(node.callee);
        // The global `require`, or CommonJS's `module.require`; a function the file defines
        // under either name is its own.
        const memberObject = callee.type === 'MemberExpression' ? unwrap(callee.object) : null;
        const memberProperty =
          callee.type === 'MemberExpression'
            ? callee.computed
              ? fixedText(unwrap(callee.property))
              : callee.property.type === 'Identifier'
                ? callee.property.name
                : undefined
            : undefined;
        const loader =
          callee.type === 'Identifier' && callee.name === 'require'
            ? callee
            : memberObject?.type === 'Identifier' && memberObject.name === 'module' && memberProperty === 'require'
              ? memberObject
              : null;
        if (loader && !resolvedVariable(context.sourceCode, loader)?.defs.length && node.arguments.length === 1) check(node.arguments[0]);
      },
      TSImportEqualsDeclaration(node) {
        if (node.importKind !== 'type' && node.moduleReference.type === 'TSExternalModuleReference') check(node.moduleReference.expression);
      },
      // Passing the library on under another name is importing it.
      ExportNamedDeclaration(node) {
        if (node.source && !onlyTypes(node.exportKind, node.specifiers, 'exportKind')) check(node.source);
      },
      ExportAllDeclaration(node) {
        if (node.exportKind !== 'type') check(node.source);
      },
    };
  },
};
