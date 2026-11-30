import { QueryClient, onlineManager } from '@tanstack/react-query';
import { ANSWER_FRESH_MS, ANSWER_HELD_MS } from './policy';

/** The connection as the browser reports it, read when reads start listening and on every change.
 * Left alone, reads assume a connection until they hear it drop, so a page that opened with the
 * connection already down failed its reads and never asked again when the connection returned. */
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') onlineManager.setEventListener(setOnline => {
  const sync = () => setOnline(navigator.onLine !== false);
  sync();
  window.addEventListener('online',sync);window.addEventListener('offline',sync);
  return ()=>{window.removeEventListener('online',sync);window.removeEventListener('offline',sync);};
});

export function createReadScope(key: string) {
  let active = true;
  const shown = new Set<string>();
  const client = new QueryClient({defaultOptions:{queries:{staleTime:ANSWER_FRESH_MS,gcTime:ANSWER_HELD_MS,retry:false,refetchOnWindowFocus:false}}});
  const scope = {key,client,input:'none' as 'none'|'keyboard'|'pointer',valid:()=>active,
    claimArrival(view:string) {if (!active || shown.has(view)) return false;shown.add(view);return scope.input !== 'keyboard';},
    clear() {active = false;shown.clear();void client.cancelQueries().catch(()=>{});client.clear();},
  };
  return scope;
}
export type ReadScope = ReturnType<typeof createReadScope>;
