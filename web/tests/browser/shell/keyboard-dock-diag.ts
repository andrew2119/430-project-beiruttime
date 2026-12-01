import { expect, test, type Page } from '@playwright/test';

// Diagnostic only, not for main: the phone keyboard spec's steps, recorded event by event, to find
// why the dock sometimes stays shown after the search field is focused and the visual viewport
// shrinks. Each round records focus moves, viewport resizes, the keyboard mark, the search field
// coming and going, and whether React had hydrated the shell and the field at each moment.

const RECORD = () => {
  const start = performance.now();
  const log: string[] = ((window as unknown as { __diag: string[] }).__diag = []);
  const hydrated = (node: Element | null) => !!node && Object.keys(node).some((key) => key.startsWith('__reactFiber'));
  const field = () => document.querySelector('main input[enterkeyhint="search"]');
  const describe = (node: EventTarget | null) => {
    if (!(node instanceof Element)) return String(node);
    return `${node.tagName.toLowerCase()}${node.className ? '.' + String(node.className).split(' ')[0] : ''}${node.isConnected ? '' : ' (gone)'}`;
  };
  const note = (what: string) => {
    const shell = document.querySelector('.bt-shell-dock');
    log.push(`${Math.round(performance.now() - start)}ms ${what} | active=${describe(document.activeElement)} field=${field() ? (hydrated(field()) ? 'hydrated' : 'server') : 'none'} shell=${hydrated(shell) ? 'hydrated' : 'server'} mark=${document.documentElement.hasAttribute('data-keyboard-open')} vh=${Math.round(visualViewport?.height ?? -1)}`);
  };
  document.addEventListener('focusin', (event) => note(`focusin ${describe(event.target)}`), true);
  document.addEventListener('focusout', (event) => note(`focusout ${describe(event.target)}`), true);
  visualViewport?.addEventListener('resize', () => note('viewport resize'));
  document.addEventListener('DOMContentLoaded', () => {
    note('domcontentloaded');
    new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === 'attributes') note(`mark ${document.documentElement.hasAttribute('data-keyboard-open') ? 'set' : 'cleared'}`);
        for (const node of record.removedNodes) if (node instanceof Element && (node.matches('input[enterkeyhint="search"]') || node.querySelector('input[enterkeyhint="search"]'))) note(`search field removed with ${describe(node)}`);
        for (const node of record.addedNodes) if (node instanceof Element && (node.matches('input[enterkeyhint="search"]') || node.querySelector('input[enterkeyhint="search"]'))) note(`search field added with ${describe(node)}`);
      }
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-keyboard-open'], childList: true, subtree: true });
  });
  addEventListener('load', () => note('load'));
};

async function round(page: Page, locale: 'en' | 'ar', holdCode: boolean) {
  await page.addInitScript(RECORD);
  let release = () => {};
  if (holdCode) {
    const held = new Promise<void>((done) => (release = done));
    await page.route((url) => url.pathname.startsWith('/_next/static/chunks/') && url.pathname.endsWith('.js'), async (route) => {
      await held;
      await route.fallback();
    });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/${locale}/watches`, holdCode ? { waitUntil: 'domcontentloaded' } : undefined);
  const note = (what: string) => page.evaluate((text) => (window as unknown as { __note?: (t: string) => void }).__note?.(text) ?? (window as unknown as { __diag: string[] }).__diag.push(`spec: ${text}`), what);
  await note('dock check');
  const field = page.locator('main input[enterkeyhint="search"]');
  await note(`field count ${await field.count()}`);
  await field.focus();
  await note('focused');
  await page.evaluate(() => {
    Object.defineProperty(visualViewport, 'height', { configurable: true, get: () => innerHeight * 0.5 });
    visualViewport!.dispatchEvent(new Event('resize'));
  });
  await note('resize dispatched');
  if (holdCode) {
    release();
    await page.waitForLoadState('load');
    await note('code released and loaded');
  }
  let hidden = false;
  try {
    await expect(page.locator('.bt-shell-dock')).toBeHidden();
    hidden = true;
  } catch {
    hidden = false;
  }
  await note(`final hidden=${hidden}`);
  // Then follow the page until its search field is hydrated, to see whether hydrating it keeps the field and its focus.
  const fieldHydrated = await page
    .waitForFunction(() => { const node = document.querySelector('main input[enterkeyhint="search"]'); return !!node && Object.keys(node).some((key) => key.startsWith('__reactFiber')); }, undefined, { timeout: 5000 })
    .then(() => true, () => false);
  await note(`field hydrated=${fieldHydrated}`);
  await page.waitForTimeout(500);
  const after = await page.evaluate(() => ({ focused: document.activeElement?.matches('main input[enterkeyhint="search"]') ?? false, mark: document.documentElement.hasAttribute('data-keyboard-open'), dock: getComputedStyle(document.querySelector('.bt-shell-dock')!).display }));
  await note(`after hydration ${JSON.stringify(after)}`);
  return { hidden, log: await page.evaluate(() => (window as unknown as { __diag: string[] }).__diag) };
}

export function diagnoseKeyboardDock() {
for (const holdCode of [false, true]) {
  for (let index = 0; index < (holdCode ? 6 : 12); index++) {
    test(`diagnostic keyboard dock ${holdCode ? 'with the code held' : 'as the spec runs'} round ${index}`, async ({ page }, info) => {
      const { hidden, log } = await round(page, index % 2 ? 'ar' : 'en', holdCode);
      console.log(`DIAG ${info.project.name} ${holdCode ? 'held' : 'plain'} round ${index} hidden=${hidden}\n  ${log.join('\n  ')}`);
      // Every round fails on purpose, so the gate keeps its record.
      expect({ hidden, recorded: true }).toEqual({ hidden, recorded: false });
    });
  }
}
}
