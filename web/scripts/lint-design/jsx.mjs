/**
 * Reading JSX for the `bt-design/*` rules: an element's tag, one attribute, a value that is
 * written out, and the words of a className.
 * A rule only judges text it can see in the file; a value that arrives through a variable
 * is left alone, never guessed at.
 */

/** A JSX tag as written: `select`, `Button`, `motion.div`, `svg:rect`. */
export function tagName(opening) {
  const read = name => {
    if (name.type === 'JSXIdentifier') return name.name;
    if (name.type === 'JSXMemberExpression') return `${read(name.object)}.${read(name.property)}`;
    return `${read(name.namespace)}:${read(name.name)}`;
  };
  return read(opening.name);
}

/** A plain HTML or SVG element: React draws a lowercase tag with no dot as one.
 *  Anything else (`Button`, `motion.div`) is a component, which owns what it does with its props. */
export function isHostTag(tag) {
  return /^[a-z]/.test(tag) && !tag.includes('.');
}

/** The text of a string written out in the file: "x", or a template with no holes. */
export function fixedText(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked ?? undefined;
  return undefined;
}

/** TypeScript's type-only wrappers: they change what the compiler believes, never the value. */
const TYPE_WRAPPERS = new Set(['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression', 'TSTypeAssertion']);

/** An expression with every type-only wrapper around it taken off (`x as const`, `x!`). */
export function unwrap(node) {
  let current = node;
  while (current && TYPE_WRAPPERS.has(current.type)) current = current.expression;
  return current;
}

/** Every alternative the source writes in an expression. */
export function alternatives(node) {
  switch (node?.type) {
    case 'JSXExpressionContainer':
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
    case 'TSNonNullExpression':
    case 'TSTypeAssertion':
      return alternatives(node.expression);
    case 'ConditionalExpression':
      return [...alternatives(node.consequent), ...alternatives(node.alternate)];
    case 'LogicalExpression':
      if (['&&', '||', '??'].includes(node.operator)) return [...alternatives(node.left), ...alternatives(node.right)];
      break;
  }
  return node ? [node] : [];
}

const visibleValue = node =>
  node === null ||
  node?.type === 'Literal' ||
  node?.type === 'JSXEmptyExpression' ||
  (node?.type === 'Identifier' && node.name === 'undefined') ||
  (node?.type === 'TemplateLiteral' && node.expressions.length === 0);

const propertyName = property =>
  property.computed ? fixedText(property.key) : property.key.type === 'Identifier' ? property.key.name : property.key.value;

/**
 * An attribute's value as React applies it: a later attribute or a visible object spread
 * replaces an earlier one.
 * `values` are the written alternatives of the value that stands, `unknown` is set when one
 * of them cannot be seen, and `replaceable` when a later spread the source does not show may
 * replace it.
 * The written values stay in that last case: a rule that refuses a written value still sees
 * them, while a name may come from the spread.
 */
export function attributeValues(opening, name) {
  let result = {present:false, unknown:false, replaceable:false, values:[]};
  const assign = value => {
    const choices = value === null ? [null] : alternatives(value);
    result = {present:true, unknown:choices.some(choice => !visibleValue(choice)), replaceable:false, values:choices};
  };
  const unseen = () => {
    result = {present:true, unknown:true, replaceable:true, values:result.values};
  };
  const spread = written => {
    // `{...({ type: "checkbox" } as const)}` spreads the same object as without the cast.
    const object = unwrap(written);
    if (object?.type !== 'ObjectExpression') {
      unseen();
      return;
    }
    for (const property of object.properties) {
      if (property.type === 'SpreadElement') spread(property.argument);
      else if (property.computed && propertyName(property) === undefined) unseen();
      else if (propertyName(property) === name) assign(property.value);
    }
  };
  for (const item of opening.attributes) {
    if (item.type === 'JSXSpreadAttribute') spread(item.argument);
    else if (item.name.type === 'JSXIdentifier' && item.name.name === name) assign(item.value);
  }
  return result;
}

/** Whether what follows this text carries on its last word: true unless it ends in white
 *  space, and `before` (what held ahead of it) when the text is empty. */
const carriesOn = (text, before) => (text ? !/\s$/.test(text) : before);

/**
 * Every piece of fixed text a className is built from: a string, the fixed parts of a
 * template, and the strings inside a call (`cn(...)`, `clsx(...)`), a conditional, an `&&`,
 * an array or the keys of a class map.
 * `glued` marks a piece that follows other text with no white space between them, so its
 * first word may be the end of another.
 * @returns {Generator<{ node: import("estree").Node, text: string, glued: boolean }>}
 */
function* pieces(node, glued = false) {
  switch (node?.type) {
    case 'Literal':
      if (typeof node.value === 'string') yield {node, text:node.value, glued};
      break;
    case 'TemplateLiteral': {
      let open = glued;
      for (const [index, quasi] of node.quasis.entries()) {
        const text = quasi.value.cooked ?? '';
        yield {node:quasi, text, glued:open};
        open = carriesOn(text, open);
        if (index < node.expressions.length) {
          yield* pieces(node.expressions[index], open);
          // Where computed text ends is unknown, so the next fixed part may carry it on.
          open = true;
        }
      }
      break;
    }
    case 'BinaryExpression':
      if (node.operator === '+') {
        const left = fixedText(node.left);
        yield* pieces(node.left, glued);
        yield* pieces(node.right, left === undefined ? true : carriesOn(left, glued));
      }
      break;
    case 'ConditionalExpression':
      yield* pieces(node.consequent, glued);
      yield* pieces(node.alternate, glued);
      break;
    case 'LogicalExpression':
      // The left of `&&` is the condition, never the class.
      if (node.operator !== '&&') yield* pieces(node.left, glued);
      yield* pieces(node.right, glued);
      break;
    case 'CallExpression':
      for (const argument of node.arguments) yield* pieces(argument);
      break;
    case 'ArrayExpression':
      for (const element of node.elements) yield* pieces(element);
      break;
    case 'ObjectExpression':
      for (const property of node.properties) {
        if (property.type === 'Property') {
          if (property.computed || property.key.type === 'Literal') yield* pieces(property.key);
        } else yield* pieces(property);
      }
      break;
    case 'SpreadElement':
      yield* pieces(node.argument);
      break;
    case 'JSXExpressionContainer':
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
    case 'TSNonNullExpression':
    case 'TSTypeAssertion':
      yield* pieces(node.expression, glued);
      break;
  }
}

/**
 * The whole words of a className attribute that are written out in the file, each with
 * where it sits.
 * A word glued to computed text on its left is skipped: `${size}bt-button` may be the end of
 * some other class.
 * @param {import("eslint").SourceCode} sourceCode
 * @returns {{ word: string, loc: import("estree").SourceLocation }[]}
 */
export function classWords(sourceCode, values) {
  const words = [];
  for (const value of values) {
    for (const piece of pieces(value)) {
      // Where the text starts inside its node, after the quote or backtick. An escape makes
      // the written text differ from its value; then the whole string is pointed at.
      const start = sourceCode.getText(piece.node).indexOf(piece.text);
      for (const match of piece.text.matchAll(/\S+/g)) {
        if (piece.glued && match.index === 0) continue;
        const from = piece.node.range[0] + start + match.index;
        const loc = start < 0 ? piece.node.loc : {start:sourceCode.getLocFromIndex(from), end:sourceCode.getLocFromIndex(from + match[0].length)};
        words.push({word:match[0], loc});
      }
    }
  }
  return words;
}
