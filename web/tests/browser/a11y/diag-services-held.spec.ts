import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { chooseTheme } from '../fixtures/worst-case';
import { settleAtRest, waitForFrame } from '../visual/at-rest';

/*
 * Diagnostic only, not for main: the services list's read is held, so the page is opened the
 * way the accessibility scan opens it while the list is still reading. Records whether the
 * at-rest wait let the page go while the list read, then lets the answer through and scans at
 * once, the way a slow machine's answer lands during the scan. Every round fails on purpose.
 */
for (const locale of ['en', 'ar'] as const) {
  for (let round = 0; round < 3; round++) {
    test(`diagnostic held services ${locale} round ${round}`, async ({ page, context, baseURL }) => {
      await chooseTheme(context, baseURL!, 'light');
      let release!: () => void;
      const held = new Promise<void>((done) => (release = done));
      await page.route('**/service-operations/v1/directory/businesses**', async (route) => {
        await held;
        await route.fallback();
      });
      await page.goto(`/${locale}/services`);
      await waitForFrame(page);
      const settled = await settleAtRest(page).then(() => 'at-rest', (error: Error) => `rest-refused: ${error.message.split('\n')[0]}`);
      const atRest = await page.evaluate(() => ({
        loading: !!document.querySelector('.bt-state[data-kind="loading"][aria-busy="true"]'),
        text: document.querySelector('.directory-list-heading')?.textContent ?? null,
      }));
      release();
      await page.waitForFunction(() => !document.querySelector('.bt-state[data-kind="loading"]'));
      const arriving = await page.evaluate(() => document.getAnimations().map((a) => `${(a.effect as KeyframeEffect | null)?.target?.className ?? '?'}:${(a as CSSAnimation).animationName ?? ''}:${a.playState}:${Math.round(Number(a.currentTime ?? 0))}`));
      const scan = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze();
      const contrast = scan.violations.flatMap((v) => v.nodes.map((n) => `${n.target.join(' ')} ${n.any[0]?.message ?? ''}`.slice(0, 220)));
      console.log(`DIAG held ${locale} round ${round} ${JSON.stringify({ settled, atRest, arriving, contrast })}`);
      expect({ settled, recorded: true }).toEqual({ settled: 'never', recorded: false });
    });
  }
}
