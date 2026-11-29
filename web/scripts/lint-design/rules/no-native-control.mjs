import { named, nativeControl, sharedComponentBindings } from '../components.mjs';
import { attributeValues, fixedText, isHostTag, tagName } from '../jsx.mjs';

const htmlKeyword = value => fixedText(value)?.replace(/[A-Z]/g, letter => letter.toLowerCase());

/**
 * `bt-design/no-native-control` (rulebook BT-UI-67): a plain HTML control where a foundation
 * component exists. The foundation one carries the look, the focus ring, the phone touch
 * target and the keyboard behaviour; a plain element quietly leaves all of them out.
 * @type {import("eslint").Rule.RuleModule}
 */
export const noNativeControl = {
  meta: {
    type: 'problem',
    docs: {description: 'Use the foundation component instead of a plain HTML control it stands in for.'},
    schema: [],
    messages: {native: 'Use {{use}} instead of a native {{element}}. How and when: {{docs}}'},
  },
  create(context) {
    const sharedComponent = sharedComponentBindings(context);
    return {
      JSXOpeningElement(node) {
        const tag = tagName(node);
        if (sharedComponent(node) || !isHostTag(tag)) return;
        const {present, values} = attributeValues(node, 'type');
        const types = [...new Set(values.map(htmlKeyword).filter(value => value !== undefined))];
        const reported = new Set();
        for (const type of types.length ? types : [undefined]) {
          const control = nativeControl(tag, type, present);
          if (!control || reported.has(control.element)) continue;
          reported.add(control.element);
          context.report({node, messageId: 'native', data: {...named(control.owners), element: control.element}});
        }
      },
    };
  },
};
