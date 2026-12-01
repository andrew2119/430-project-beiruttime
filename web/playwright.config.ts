import { defineConfig } from '@playwright/test';

/**
 * The browser suite: five browsers and screen sizes over the real app.
 *
 * The app is the production build served by `next start`. Point the suite at a
 * running app with PLAYWRIGHT_BASE_URL; without it the suite serves this
 * checkout's own build on localhost:3000, and an app already listening there
 * is reused instead of started twice.
 *
 * Every output stays inside web/: results, traces and shots in test-results/,
 * the HTML report in playwright-report/.
 *
 * Playwright owns *.spec.ts and *.visual.ts under tests/browser/; Vitest owns
 * *.test.ts and *.test.tsx, so the two runners never pick up each other's files.
 *
 * Desktop Chromium runs every spec. Each other project names the specs it
 * runs, so a new spec joins it on purpose; web/scripts/browser-projects.test.mjs
 * pins the projects, their order, their engines and these lists.
 */
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000';
const local = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\/?$/.test(baseURL);
const { hostname, port } = new URL(baseURL);

const desktop = { width: 1440, height: 900 } as const;
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } as const;

export default defineConfig({
  testDir: 'tests/browser',
  testMatch: ['**/*.spec.ts', '**/*.visual.ts'],
  outputDir: 'test-results',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 2,
  reporter: [
    [process.env.CI ? 'dot' : 'list'],
    ['html', { outputFolder: 'playwright-report', open: 'never' }],
    ['json', { outputFile: 'test-results/results.json' }],
  ],
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    serviceWorkers: 'block',
  },
  projects: [
    // Without --disable-partial-raster Chromium at 1x draws the edge pixels of
    // rounded corners a few colour steps apart from one load to the next.
    { name: 'desktop-chromium', use: { browserName: 'chromium', viewport: desktop, launchOptions: { args: ['--disable-partial-raster'] } } },
    // The phone frame on Chromium: touch targets, the browser bar, the phone
    // menu and the computed look at a phone's width.
    {
      name: 'phone-chromium',
      testMatch: ['**/a11y/axe.spec.ts', '**/a11y/browser-bar.spec.ts', '**/shell/phone-navigation.spec.ts', '**/visual/computed.visual.ts'],
      use: { browserName: 'chromium', ...phone },
    },
    // The phone frame on Safari's engine: the same phone checks, and a language
    // change keeping what a person has typed or picked. WebKit on a standard
    // hosted runner needs a longer budget per test.
    {
      name: 'phone-webkit',
      testMatch: ['**/a11y/axe.spec.ts', '**/a11y/browser-bar.spec.ts', '**/shell/phone-navigation.spec.ts', '**/visual/computed.visual.ts', '**/locale-retention.spec.ts'],
      timeout: 90_000,
      use: { browserName: 'webkit', ...phone },
    },
    // Pages, focus and motion for a person who asked for less motion.
    {
      name: 'reduced-motion',
      testMatch: ['**/a11y/axe.spec.ts', '**/findings/f43-phone-watch.spec.ts', '**/findings/f43-watch-slow-machine.spec.ts', '**/findings/fit-phone-title-freeze.spec.ts', '**/lab/demo-personalize-dial.spec.ts', '**/lab/demo-personalize-engraving.spec.ts', '**/motion/language-switch.spec.ts', '**/motion/list-motion.spec.ts', '**/motion/press-everywhere.spec.ts', '**/motion/press.spec.ts', '**/motion/reduced-motion.spec.ts', '**/motion/reduced-settle.spec.ts', '**/motion/surface-motion.spec.ts', '**/motion/theme-first-click.spec.ts', '**/shell/header-never-covers.spec.ts', '**/shell/phone-pages.spec.ts', '**/shell/nav-icons.spec.ts', '**/shell/route-focus.spec.ts', '**/shell/phone-navigation.spec.ts', '**/shell/sidebar.spec.ts', '**/visual/computed.visual.ts'],
      use: { browserName: 'chromium', viewport: desktop, contextOptions: { reducedMotion: 'reduce' } },
    },
    // The desktop frame on Safari's engine: what its drawing, colour, type and
    // keyboard focus can change. WebKit on a standard hosted runner needs a
    // longer budget per test.
    {
      name: 'desktop-webkit',
      testMatch: [
        '**/a11y/axe.spec.ts',
        '**/a11y/contrast-scan-decides.spec.ts',
        '**/a11y/heading-focus-ring.spec.ts',
        '**/a11y/muted-ink-contrast.spec.ts',
        '**/a11y/shared-focus-ring.spec.ts',
        '**/a11y/type-ladder.spec.ts',
        '**/routing/front-door.spec.ts',
        '**/shell/route-focus.spec.ts',
        '**/shell/sidebar.spec.ts',
        '**/visual/computed.visual.ts',
        '**/locale-retention.spec.ts',
      ],
      timeout: 90_000,
      use: { browserName: 'webkit', viewport: desktop },
    },
  ],
  webServer: local
    ? {
        command: `node node_modules/next/dist/bin/next start --hostname ${hostname} --port ${port || '80'}`,
        url: baseURL,
        reuseExistingServer: true,
        timeout: 120_000,
      }
    : undefined,
});
