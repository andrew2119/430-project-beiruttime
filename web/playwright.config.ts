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
    { name: 'phone-chromium', use: { browserName: 'chromium', ...phone } },
    // WebKit on a standard hosted runner needs a longer budget per test.
    { name: 'phone-webkit', timeout: 90_000, use: { browserName: 'webkit', ...phone } },
    { name: 'reduced-motion', use: { browserName: 'chromium', viewport: desktop, contextOptions: { reducedMotion: 'reduce' } } },
    { name: 'desktop-webkit', timeout: 90_000, use: { browserName: 'webkit', viewport: desktop } },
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
