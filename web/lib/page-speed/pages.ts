import { shellPath } from '@/shell/foundation/path';
import type { ReadScope } from './scope';
import { warmAnyRead } from './definition';
import { matchPage } from './table';
const ORIGIN = 'https://beirut-time.invalid';
/** A page of the engine table that may be warmed. Being under the shell prefix grants nothing:
 * an address outside the table, or a page that must never be prepared ahead, answers null. */
export function pageFor(address:string) {
  let url:URL;
  try {url = new URL(address,ORIGIN);} catch {return null;}
  if (url.origin !== ORIGIN || url.hash || /[\\\u0000-\u0020]/.test(address)) return null;
  const page = matchPage(shellPath(url.pathname));
  return page?.warm ? page : null;
}
/** Asks ahead the shared reads the page asks first, under the same keys the page will use. */
export async function warmPageAnswers(address:string,scope:ReadScope) {
  const page = pageFor(address);if (!page?.reads || !scope.valid()) return;
  const readsFor = await page.reads();
  if (!scope.valid()) return;
  const query = new URL(address,ORIGIN).searchParams;
  await Promise.all(readsFor({params:page.params,query}).map(read=>warmAnyRead(scope,read)));
}
/** One same-document query update preserves unrelated values and the hash.
 * It never changes the path or document language, starts a load or keys a component. */
export function replacePageQuery(values:Record<string,string>) {
  const url = new URL(window.location.href);
  for (const [name,value] of Object.entries(values)) url.searchParams.set(name,value);
  window.history.replaceState(null,'',url);
  return url;
}
