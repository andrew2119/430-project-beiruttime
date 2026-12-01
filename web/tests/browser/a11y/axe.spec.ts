import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { chooseTheme, localePath, PREFERENCES } from '../fixtures/worst-case';
import { describeBreaks, textBreaks } from '../helpers/bounded-boxes';
import { engineFloor, rulebookFloors, versionAtLeast } from '../helpers/browser-floors';
import { undersizedTargets } from '../helpers/touch-targets';
import { openRoute } from '../helpers/route-open';
import { openAtRest, PHONE_WIDTH, settleAtRest } from '../visual/at-rest';

/**
 * Accessibility of every page that opens without signing in, in both locales
 * and both themes: an axe scan against WCAG 2.2 A and AA, then what a person
 * can see and reach (no text cut, spilled or overlapped, and on a phone every
 * control in the page's main region at least 44 by 44).
 *
 * Every visit is also held to the page's content security policy: the
 * document must carry the enforced nonce policy that web/proxy.ts sets, and
 * nothing the page loads or runs, from before its first script to the end of
 * the test, may be refused by it. A test that passes its own check still fails
 * if its visit raised a policy violation.
 *
 * Pages behind a sign-in are not scanned here yet; they join this list once
 * the browser suite signs in as each kind of person and each person's pages
 * are named.
 */
const ROUTES = [
  { name: 'services', route: '/services' },
  { name: 'about', route: '/about' },
] as const;

/** The rulebook whose browser floors table the capabilities record holds each engine to. */
const RULEBOOK = resolvePath(__dirname, '../../../../docs/frontend-rules.md');

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/** The enforced script rule: this request's own nonce, and only what it loads. */
const NONCE_POLICY = /script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/;

/**
 * Watches one visit under the content security policy: the policy headers of
 * the page's own document response, and every violation the document
 * dispatches, recorded from before its first script.
 */
async function watchPolicy(page: Page, path: string) {
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __btPolicySeen: string[] }).__btPolicySeen = seen;
    document.addEventListener(
      'securitypolicyviolation',
      (event) => {
        const target = event.target as Element | null;
        const element = target && 'outerHTML' in target ? target.outerHTML.slice(0, 120) : event.blockedURI;
        seen.push(`${event.disposition} ${event.effectiveDirective} ${element}`);
      },
      true,
    );
  });
  let headers: Record<string, string> | undefined;
  page.on('response', (response) => {
    if (!headers && response.request().resourceType() === 'document' && new URL(response.url()).pathname === path) headers = response.headers();
  });
  return async () => {
    const violations = await page.evaluate(() => [...((window as unknown as { __btPolicySeen?: string[] }).__btPolicySeen ?? [])]);
    return {
      enforced: NONCE_POLICY.test(headers?.['content-security-policy'] ?? ''),
      reportOnly: headers?.['content-security-policy-report-only'] ?? null,
      violations,
    };
  };
}

/** What every visit must read: the nonce policy enforced, nothing report-only, nothing refused. */
const UNDER_POLICY = { enforced: true, reportOnly: null, violations: [] };

for (const { locale, theme } of PREFERENCES) {
  for (const { name, route } of ROUTES) {
    test.describe(`${name} in ${locale} ${theme}`, () => {
      let readPolicy: Awaited<ReturnType<typeof watchPolicy>>;

      test.beforeEach(async ({ page, context, baseURL }) => {
        const path = localePath(locale, route);
        await chooseTheme(context, baseURL!, theme);
        readPolicy = await watchPolicy(page, path);
        // A loaded runner can hold the engine for seconds before the page draws its heading, so the
        // page opens the way every slow-runner route does (helpers/route-open.ts), then comes to rest.
        await openRoute(page, path);
        await settleAtRest(page);
      });

      // The same visit fails on any policy violation, whatever its test read.
      test.afterEach(async () => {
        expect(await readPolicy(), `${localePath(locale, route)} loads under the nonce policy`).toEqual(UNDER_POLICY);
      });

      test('loads under the enforced nonce policy with no policy violation', async () => {
        expect(await readPolicy()).toEqual(UNDER_POLICY);
      });

      test('has no axe violations', async ({ page }) => {
        const results = await new AxeBuilder({ page }).withTags(WCAG).analyze();
        await test.info().attach('axe', { body: JSON.stringify(results.violations, null, 2), contentType: 'application/json' });
        expect(results.violations.map(({ id, impact, nodes }) => `${id} (${impact}): ${nodes.map((node) => node.target.join(' ')).join(', ')}`)).toEqual([]);
      });

      test('shows all of its text', async ({ page }) => {
        const breaks = await textBreaks(page);
        expect(breaks, describeBreaks(breaks)).toEqual([]);
      });

      test('gives every control a full touch target on a phone', async ({ page }) => {
        test.skip((page.viewportSize()?.width ?? 0) > PHONE_WIDTH, 'touch targets are a phone measurement');
        expect(await undersizedTargets(page)).toEqual([]);
      });
    });
  }
}

/**
 * Each browser run records its engine and the rendering features the pages
 * rely on, so a result from a browser without them is never read as a pass.
 * The engine's version must be at or above the lowest floor in
 * docs/frontend-rules.md of the browsers that engine stands for
 * (helpers/browser-floors.ts), so a run on an engine older than every browser
 * the marketplace supports fails instead of passing for them.
 * Grid, oklch colours, colour mixing and container queries carry layout and
 * colour with no fallback, so a run without them fails here. Backdrop blur,
 * relative colours and scroll-driven motion each have a drawn fallback
 * (web/styles/tabs.css, web/styles/shell.css, web/styles/sticky.css), so they
 * are recorded for the reader and not required.
 */
test('browser identity and required rendering capabilities are recorded', async ({ page, browser, browserName }, info) => {
  await openAtRest(page, localePath('en', '/about'));
  const evidence = await page.evaluate(() => ({
    userAgent: navigator.userAgent,
    viewport: { width: innerWidth, height: innerHeight },
    required: {
      grid: CSS.supports('display', 'grid'),
      oklch: CSS.supports('color', 'oklch(50% 0.1 30)'),
      colorMix: CSS.supports('color', 'color-mix(in oklab, red, blue)'),
      containerQueries: CSS.supports('container-type', 'inline-size'),
    },
    withFallback: {
      backdropFilter: CSS.supports('backdrop-filter', 'blur(2px)') || CSS.supports('-webkit-backdrop-filter', 'blur(2px)'),
      relativeColor: CSS.supports('color', 'oklch(from red calc(l - 0.1) c h)'),
      scrollTimeline: CSS.supports('animation-timeline', 'scroll()'),
    },
  }));
  await info.attach('browser-capabilities.json', {
    body: JSON.stringify({ project: info.project.name, browserName, browserVersion: browser.version(), ...evidence }, null, 2),
    contentType: 'application/json',
  });
  expect(evidence.required).toEqual({ grid: true, oklch: true, colorMix: true, containerQueries: true });
  const floor = engineFloor(rulebookFloors(readFileSync(RULEBOOK, 'utf8')), browserName);
  expect(floor, `docs/frontend-rules.md sets a floor for a browser ${browserName} stands for`).not.toBeNull();
  expect(versionAtLeast(browser.version(), floor!), `${browserName} ${browser.version()} is at or above its lowest floor, ${floor}`).toBe(true);
});
