import { afterEach, describe, expect, it, vi } from 'vitest';

describe('the connection reads see', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });
  it('starts from what the browser reports, not from an assumed connection', async () => {
    const network = new EventTarget();
    const browser = { onLine: false };
    vi.stubGlobal('window', network);vi.stubGlobal('navigator', browser);
    vi.resetModules();
    await import('./scope');
    const { onlineManager } = await import('@tanstack/react-query');
    expect(onlineManager.isOnline()).toBe(false);
    browser.onLine = true;network.dispatchEvent(new Event('online'));
    expect(onlineManager.isOnline()).toBe(true);
    browser.onLine = false;network.dispatchEvent(new Event('offline'));
    expect(onlineManager.isOnline()).toBe(false);
  });
});
