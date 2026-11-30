import { admitRoute, matchRoute, routeCodeImport, routeReadImport } from '@/shell/foundation/page-registry';
import { warmPageRead } from './definition';
import type { ReadScope } from './scope';
export { matchRoute } from '@/shell/foundation/page-registry';

export function pageFor(address: string) {return admitRoute(matchRoute(address));}

export function warmPageCode(address: string) {
  const page = pageFor(address);
  return page?.mode === 'code-only' ? routeCodeImport(page.route)?.() : undefined;
}

export async function warmPageAnswers(address: string, scope: ReadScope, allowed: () => boolean = () => true) {
  const match = matchRoute(address);
  if (!match || match.entry.mode !== 'safe-first-read' || !match.entry.read || !scope.valid() || !allowed()) return false;
  const load = routeReadImport(match.entry.read);
  if (!load) return false;
  const reads = await load();
  if (!scope.valid() || !allowed()) return false;
  const requested = await Promise.all(reads(match).slice(0, 2).map(async read => {
    if (!scope.valid() || !allowed()) return false;
    if ('warmFirst' in read) return read.warmFirst(scope);
    if (read.warm !== 'safe') return false;
    await warmPageRead(scope, read);
    return true;
  }));
  return requested.some(Boolean);
}
