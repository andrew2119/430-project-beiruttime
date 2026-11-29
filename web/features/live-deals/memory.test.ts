import { afterEach, expect, it, vi } from 'vitest';
import { memoryKey } from './tracking';

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

it('forgets what a tab has shown when the account changes or signs out, and keeps it across a reload', async () => {
  const values = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    get length() { return values.size; }, key: (at: number) => [...values.keys()][at] ?? null,
    getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  vi.stubGlobal('window', new EventTarget());
  let state = await import('@/shell/private-state');
  state.setAccessContext('first-session', ['buyer']);
  values.set(memoryKey('first'), '{}');
  values.set('bt-sample-tab', 'demo:buyer');
  vi.resetModules();
  state = await import('@/shell/private-state'); // A reload of the same signed-in tab.
  state.setAccessContext('first-session', ['buyer']);
  expect(values.has(memoryKey('first'))).toBe(true);
  state.setAccessContext('second-session', ['buyer']);
  expect(values.has(memoryKey('first'))).toBe(false);
  values.set(memoryKey('second'), '{}');
  state.setAccessContext(null);
  expect(values.has(memoryKey('second'))).toBe(false);
  expect(values.get('bt-sample-tab')).toBe('demo:buyer');
});
