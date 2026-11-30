import { test, expect, type Page } from '@playwright/test';

/**
 * Reduced motion is decided in one block (web/styles/bt-motion.css). The older
 * parts hold no block of their own: they read that block's switch,
 * `--bt-if-reduced-motion`, next to their own move. This walks the built
 * site with and without reduced motion and checks that the switch reaches the
 * page, and that the older parts it serves keep their fade, keep their colour
 * change and drop their move.
 */

const states = [
  { reducedMotion: 'reduce', reduced: true },
  { reducedMotion: 'no-preference', reduced: false },
] as const;

async function open(page: Page, reducedMotion: 'reduce' | 'no-preference') {
  await page.emulateMedia({ reducedMotion });
  await page.goto('/en', { waitUntil: 'networkidle' });
}

/** Adds a part to the page, reads it, and takes it away again. */
async function probe<T>(page: Page, html: string, read: (element: HTMLElement) => T): Promise<T> {
  await page.evaluate(markup => {
    const host = document.createElement('div');
    host.setAttribute('data-motion-probe', '');
    host.innerHTML = markup;
    document.body.append(host);
  }, html);
  const part = page.locator('[data-motion-probe] > *').first();
  try {
    return await part.evaluate(read as (element: Element) => T);
  } finally {
    await page.evaluate(() => document.querySelectorAll('[data-motion-probe]').forEach(host => host.remove()));
  }
}

for (const { reducedMotion, reduced } of states) {
  test(`the one switch reaches every part (${reducedMotion})`, async ({ page }) => {
    await open(page, reducedMotion);
    const transform = await probe(page, '<div style="--_reduced: var(--bt-if-reduced-motion) none; transform: var(--_reduced, translateX(5px))"></div>', element => getComputedStyle(element).transform);
    expect(transform).toBe(reduced ? 'none' : 'matrix(1, 0, 0, 1, 5, 0)');
  });

  test(`an older window fades in place and keeps its fast fade (${reducedMotion})`, async ({ page }) => {
    await open(page, reducedMotion);
    const opened = await probe(page, '<div class="pg-modal" data-state="open"></div>', element => {
      const style = getComputedStyle(element);
      return { name: style.animationName, duration: style.animationDuration };
    });
    expect(opened.name).toBe(reduced ? 'bt-fade-in' : 'pg-modalIn');
    if (reduced) expect(opened.duration).toBe('0.15s');
    const closed = await probe(page, '<div class="pg-modal" data-state="closed"></div>', element => getComputedStyle(element).animationName);
    expect(closed).toBe(reduced ? 'pg-fadeOut' : 'pg-modalOut');
  });

  test(`an older button keeps its colour change and drops its press travel (${reducedMotion})`, async ({ page }) => {
    await open(page, reducedMotion);
    const durations = await probe(page, '<button class="ui-btn" type="button">x</button>', element => getComputedStyle(element).transitionDuration.split(',').map(part => part.trim()));
    if (reduced) {
      expect(durations).toHaveLength(3);
      expect(durations.slice(0, 2)).toEqual(['0.15s', '0.15s']);
      expect(Number.parseFloat(durations[2])).toBeLessThan(0.001);
    } else {
      expect(durations.every(part => part === '0.15s')).toBe(true);
    }
  });

  test(`a hovered raised button keeps its resting lift under reduced motion (${reducedMotion})`, async ({ page, isMobile }) => {
    test.skip(isMobile, 'Hovered with a mouse');
    await open(page, reducedMotion);
    await page.evaluate(() => {
      const host = document.createElement('div');
      host.setAttribute('data-motion-probe', '');
      host.style.cssText = 'position:fixed;inset-block-start:200px;inset-inline-start:200px;z-index:2147483647';
      host.innerHTML = '<button class="pg-chonk" type="button"><span>Lift</span></button>';
      document.body.append(host);
    });
    const button = page.locator('[data-motion-probe] .pg-chonk');
    await button.hover();
    await expect.poll(() => button.evaluate(element => getComputedStyle(element.querySelector('span')!).transform))
      .toBe(reduced ? 'matrix(1, 0, 0, 1, 0, -2)' : 'matrix(1, 0, 0, 1, 0, -3)');
  });
}
