import { named, sharedComponentBindings } from '../components.mjs';
import { attributeValues, classWords, fixedText, unwrap } from '../jsx.mjs';

/** The classes of a child that only a screen reader reads: the foundation's own, and the
 *  styling library's. */
const HIDDEN_LABELS = ['bt-sr-only', 'sr-only'];

const EMPTY_OUTCOME = Symbol('empty');

function writtenExpression(value) {
  let expression = value;
  while (
    expression?.parent &&
    (['ConditionalExpression', 'LogicalExpression'].includes(expression.parent.type) || unwrap(expression.parent) !== expression.parent)
  )
    expression = expression.parent;
  return expression;
}

function isLiteralFalsy(value) {
  return (
    value === EMPTY_OUTCOME ||
    (value?.type === 'Identifier' && value.name === 'undefined') ||
    (value?.type === 'Literal' && [false, null, 0, ''].includes(value.value))
  );
}

function isLiteralNullish(value) {
  return (value?.type === 'Identifier' && value.name === 'undefined') || (value?.type === 'Literal' && value.value === null);
}

/** Every value an expression can draw, with an empty outcome for the `&&` that draws nothing. */
function drawnOutcomes(value) {
  if (value?.type === 'JSXExpressionContainer') return drawnOutcomes(value.expression);
  const unwrapped = unwrap(value);
  if (unwrapped !== value) return drawnOutcomes(unwrapped);
  if (value?.type === 'ConditionalExpression') return [...drawnOutcomes(value.consequent), ...drawnOutcomes(value.alternate)];
  if (value?.type === 'LogicalExpression') {
    if (value.operator === '&&') return [EMPTY_OUTCOME, ...drawnOutcomes(value.right)];
    if (value.operator === '||') return [...drawnOutcomes(value.left).filter(outcome => !isLiteralFalsy(outcome)), ...drawnOutcomes(value.right)];
    if (value.operator === '??') return [...drawnOutcomes(value.left).filter(outcome => !isLiteralNullish(outcome)), ...drawnOutcomes(value.right)];
  }
  return [value];
}

/** Whether a value is not plainly absent or empty in the source. */
function namesOutcome(value) {
  if (!value || value === EMPTY_OUTCOME || value.type === 'JSXEmptyExpression') return false;
  if (value.type === 'Identifier' && value.name === 'undefined') return false;
  if (value.type === 'Literal' && value.value === null) return false;
  const text = fixedText(value);
  return text === undefined || text.trim() !== '';
}

const names = value => drawnOutcomes(writtenExpression(value)).every(namesOutcome);

/** Whether a naming attribute has a usable or computed final value; a later spread the
 *  source does not show may carry the name, so it counts as one. */
const attributeNames = ({present, unknown, replaceable, values}) =>
  replaceable || (!values.some(value => !names(value)) && (unknown || (present && values.length > 0)));

/**
 * `bt-design/icon-button-name` (rulebook BT-UI-70): the foundation button drawn as an icon
 * alone, with nothing a screen reader can read out. It is named by the props the component
 * passes on as a name (for the foundation button, `aria-label` only), or by a child carrying
 * a hidden-label class. A spread whose contents are not visible may carry the name, so it is
 * left alone.
 * @type {import("eslint").Rule.RuleModule}
 */
export const iconButtonName = {
  meta: {
    type: 'problem',
    docs: {description: 'Give an icon-only foundation button a name a screen reader can read.'},
    schema: [],
    messages: {
      unnamed:
        'Give {{use}} a name when it is drawn with {{prop}}="{{value}}": {{naming}}, or a child with the bt-sr-only or sr-only class. How and when: {{docs}}',
    },
  },
  create(context) {
    const {sourceCode} = context;
    const sharedComponent = sharedComponentBindings(context);
    /** Whether one written value draws words: text, a number, an element with words, or a
     *  value the source does not show (a variable may hold the name); never an empty or blank
     *  string, `null`, `undefined` or a boolean. */
    const shows = node => {
      if (!node || node === EMPTY_OUTCOME || node.type === 'JSXEmptyExpression') return false;
      if (node.type === 'JSXText') return Boolean(node.value.trim());
      if (node.type === 'JSXElement' || node.type === 'JSXFragment') return hasContent(node);
      if (node.type === 'Identifier' && node.name === 'undefined') return false;
      if (node.type === 'Literal') return typeof node.value === 'number' || (typeof node.value === 'string' && node.value.trim() !== '');
      const text = fixedText(node);
      return text === undefined || text.trim() !== '';
    };
    /** Whether an element draws words in every alternative the source writes for them. */
    const hasContent = element =>
      element.children.some(child => {
        if (child.type !== 'JSXExpressionContainer') return shows(child);
        const outcomes = drawnOutcomes(child.expression);
        return outcomes.length > 0 && outcomes.every(shows);
      });
    /** Whether a child carries a hidden label in every alternative the source writes: one
     *  branch without a label leaves the button with no name when that branch is drawn. */
    const hasHiddenLabel = root => {
      const outcomes = drawnOutcomes(root);
      return (
        outcomes.length > 0 &&
        outcomes.every(node => {
          if (!node || node === EMPTY_OUTCOME) return false;
          if (node.type === 'JSXElement') {
            const words = classWords(sourceCode, attributeValues(node.openingElement, 'className').values);
            if (words.some(({word}) => HIDDEN_LABELS.includes(word)) && hasContent(node)) return true;
            return node.children.some(child => hasHiddenLabel(child));
          }
          if (node.type === 'JSXFragment') return node.children.some(child => hasHiddenLabel(child));
          return false;
        })
      );
    };
    return {
      JSXOpeningElement(node) {
        const component = sharedComponent(node);
        const iconOnly = component?.iconOnly;
        if (!iconOnly || !attributeValues(node, iconOnly.prop).values.some(value => fixedText(value) === iconOnly.value)) return;
        if (iconOnly.names.some(name => attributeNames(attributeValues(node, name)))) return;
        if (node.parent.children.some(child => hasHiddenLabel(child))) return;
        const naming = `an ${iconOnly.names.join(' or ')}`;
        context.report({node, messageId: 'unnamed', data: {...named([component]), prop: iconOnly.prop, value: iconOnly.value, naming}});
      },
    };
  },
};
