import { useSyncExternalStore } from 'react';
import { sampleKeyShape } from '@/features/identity/sample-accounts';

/** The kit key. The demo link opens the kit page with the key in its fragment; the kit page
 * hands it here and strips it from the address bar at once. It is kept in this browser's local
 * storage, so the Lab in any tab of that browser can open a signed-in sample tab. It is never
 * shown, logged or sent in a path or query: it only travels in the fragment of a sample tab
 * address, built at the click, and a fragment never reaches the server. */
const keyName = 'bt-lab-key';
const changed = 'bt:lab-key';

function read(): string | null {
  let raw: string | null = null;
  try { raw = localStorage.getItem(keyName); } catch { /* No storage: no key is kept. */ }
  return sampleKeyShape(raw) ? raw : null;
}
function subscribe(notify: () => void) {
  const storage = (event: StorageEvent) => { if (event.key === null || event.key === keyName) notify(); };
  window.addEventListener('storage', storage);
  window.addEventListener(changed, notify);
  return () => { window.removeEventListener('storage', storage); window.removeEventListener(changed, notify); };
}

/** The kept key as stored right now, for a click handler. */
export function readLabKey(): string | null {
  return read();
}

/** The kept key, for a view: null on the server. */
export function useLabKey(): string | null {
  return useSyncExternalStore(subscribe, read, () => null);
}

/** Keeps a key that has the right shape; returns whether it was kept. The kit page calls this
 * when the demo link opens it, so the key arrives with the link and nothing is typed. */
export function keepLabKey(value: string): boolean {
  const key = value.trim();
  if (!sampleKeyShape(key)) return false;
  try { localStorage.setItem(keyName, key); } catch { return false; }
  window.dispatchEvent(new Event(changed));
  return true;
}
