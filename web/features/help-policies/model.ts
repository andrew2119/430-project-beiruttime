import guidance from '@contracts/contracts-comms/help-policies/guidance.v1.json';
import type { HelpArticle } from '@contracts/contracts-comms/help-policies/v1';
export const policyGuidance = guidance;
/** Reads Arabic digits and number marks as their English forms, so a number finds a section however it is typed.
 * A line break reads as a space, so a phrase is found across two rules. */
const fold = (value:string) => value.toLocaleLowerCase().replaceAll('\n', ' ').replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit))).replaceAll('٬', ',').replaceAll('٫', '.').replaceAll('٪', '%');
/** Search both versions so changing the reading language preserves results. */
export function helpMatches(query:string, items:readonly HelpArticle[] = guidance.articles) {
  const needle = fold(query.slice(0,200).trim());
  return items.filter(item=>[item.en.title,item.en.body,item.ar.title,item.ar.body].some(value=>fold(value).includes(needle)));
}
