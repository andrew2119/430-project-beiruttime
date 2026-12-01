import { expect, test } from '@playwright/test';
import { chooseTheme } from '../fixtures/worst-case';
import { PAGE_HEADING, settleAtRest } from '../visual/at-rest';

/*
 * Diagnostic only, not for main: what the services page does on Safari's engine between the
 * address answering, the heading showing, the page being called at rest and a second later.
 * Every round fails on purpose, so the gate keeps its record.
 */
test.skip(({ browserName }) => browserName !== 'webkit', 'Safari engine only');

for (const locale of ['en', 'ar'] as const) {
  for (let round = 0; round < 4; round++) {
    test(`diagnostic services ${locale} round ${round}`, async ({ page, context, baseURL }) => {
      await chooseTheme(context, baseURL!, 'light');
      await page.addInitScript(() => {
        const log: unknown[] = [];
        const now = () => Math.round(performance.now());
        (window as unknown as { __diag: unknown[] }).__diag = log;
        let beat = now(), frame = now();
        const tick = () => { const t = now(); if (t - beat > 250) log.push({ k: 'task-gap', t, gap: t - beat }); beat = t; setTimeout(tick, 50); };
        setTimeout(tick, 50);
        const draw = () => { const t = now(); if (t - frame > 250) log.push({ k: 'frame-gap', t, gap: t - frame }); frame = t; requestAnimationFrame(draw); };
        requestAnimationFrame(draw);
        const seen: Record<string, boolean> = {};
        const look = () => {
          const state = {
            h1: !!document.querySelector('#main-content :is(.bt-page h1, h1.hx-title)'),
            pageWait: !!document.querySelector('.bt-page-wait'),
            loading: !!document.querySelector('.bt-state[data-kind="loading"]'),
            arrival: !!document.querySelector('[data-bt-arrival]'),
            listed: document.querySelectorAll('.directory-business').length > 0,
            heading: document.querySelector('.directory-list-heading p')?.textContent ?? null,
          };
          const key = JSON.stringify(state);
          if (!seen[key]) { seen[key] = true; log.push({ k: 'dom', t: now(), ...state }); }
        };
        new MutationObserver(look).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
        for (const kind of ['animationstart', 'transitionrun'] as const) addEventListener(kind, event => {
          const target = event.target as Element;
          log.push({ k: kind, t: now(), on: `${target.tagName}.${String(target.className).slice(0, 40)}`, name: (event as AnimationEvent).animationName ?? (event as TransitionEvent).propertyName });
        }, true);
        new PerformanceObserver(list => { for (const entry of list.getEntries()) if (entry.name.includes('/api/')) log.push({ k: 'read', t: Math.round(entry.startTime), end: Math.round((entry as PerformanceResourceTiming).responseEnd), u: new URL(entry.name).pathname.slice(-40) }); }).observe({ type: 'resource', buffered: true });
        addEventListener('DOMContentLoaded', () => log.push({ k: 'ready', t: now() }));
      });
      const response = await page.goto(`/${locale}/services`);
      expect(response?.status()).toBe(200);
      const mark = async (k: string) => page.evaluate(k => { (window as unknown as { __diag: unknown[] }).__diag.push({ k, t: Math.round(performance.now()) }); }, k);
      await mark('goto-done');
      await expect(page.locator(PAGE_HEADING).first()).toBeVisible({ timeout: 30_000 });
      await mark('heading-seen');
      await settleAtRest(page);
      await mark('at-rest');
      const running = await page.evaluate(() => document.getAnimations().map(motion => `${(motion.effect as KeyframeEffect | null)?.target?.className}:${motion.playState}`));
      await page.evaluate(() => new Promise(done => setTimeout(done, 1500)));
      await mark('later');
      const log = await page.evaluate(() => (window as unknown as { __diag: unknown[] }).__diag);
      console.log(`DIAG services ${locale} round ${round} running-at-rest=${JSON.stringify(running)} ${JSON.stringify(log)}`);
      expect({ recorded: true }).toEqual({ recorded: false });
    });
  }
}
