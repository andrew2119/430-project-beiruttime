import { DECLARED_CLASSES, RECIPE_CLASSES, named, recipeFamily, sharedComponentBindings } from '../components.mjs';
import { attributeValues, classWords, isHostTag, tagName } from '../jsx.mjs';

/**
 * `bt-design/no-recipe-class` (rulebook BT-UI-69): a foundation component's own recipe class
 * written by hand on a plain element. The class is only the component's paint; the element
 * under it misses what the component does around the paint, and it drifts the day the
 * component changes. A className on a component is the component's own business and is never
 * reported. Which classes count, and where a made-up name is caught: components.mjs.
 * @type {import("eslint").Rule.RuleModule}
 */
export const noRecipeClass = {
  meta: {
    type: 'problem',
    docs: {description: 'Use the foundation component instead of writing its recipe class on a plain element.'},
    schema: [],
    messages: {
      recipe: 'Use {{use}} instead of the recipe class "{{word}}" on a plain <{{tag}}>. How and when: {{docs}}',
      unknown:
        'The class "{{word}}" on a plain <{{tag}}> is named inside the "{{family}}" family of {{use}}, and no stylesheet declares it. Use {{use}}, or give your own class a name outside that family. How and when: {{docs}}',
    },
  },
  create(context) {
    const sharedComponent = sharedComponentBindings(context);
    return {
      JSXOpeningElement(node) {
        const tag = tagName(node);
        if (sharedComponent(node) || !isHostTag(tag)) return;
        for (const {word, loc} of classWords(context.sourceCode, attributeValues(node, 'className').values)) {
          const {family, owners} = recipeFamily(word);
          // Outside every family: page chrome, a type style or a class of the page's own.
          if (!owners.length) continue;
          if (RECIPE_CLASSES.has(word)) context.report({loc, messageId: 'recipe', data: {...named(owners), word, tag}});
          // A name no stylesheet declares, made up in a component's own space.
          else if (!DECLARED_CLASSES.has(word)) context.report({loc, messageId: 'unknown', data: {...named(owners), family, word, tag}});
        }
      },
    };
  },
};
