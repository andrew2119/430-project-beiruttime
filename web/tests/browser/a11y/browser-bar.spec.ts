import { expect, test, type Page } from '@playwright/test';

/**
 * The phone browser bar takes the page colour of the theme on screen, so it
 * reads as part of the page instead of a coloured strip. The server writes the
 * saved theme's colour into the `theme-color` meta and the theme provider
 * repaints it on every change.
 */

const THEMES = ['light', 'dark'] as const;

/** The colour the browser resolves for a CSS colour, as `rgb(r, g, b)`. */
async function resolved(page: Page, colour: string) {
  return page.evaluate(value => {
    const probe = document.createElement('i');
    probe.style.color = value;
    document.body.append(probe);
    const result = getComputedStyle(probe).color;
    probe.remove();
    return result;
  }, colour);
}

async function browserBar(page: Page) {
  const metas = await page.locator('meta[name="theme-color"]').evaluateAll(nodes => nodes.map(node => ({
    content: node.getAttribute('content') ?? '', media: node.getAttribute('media'),
  })));
  const canvas = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bt-canvas').trim());
  return { metas, canvas };
}

for (const theme of THEMES) test(`the browser bar is the ${theme} page colour from the first paint`, async ({ page, baseURL }) => {
  await page.context().addCookies([{ name: 'bt-theme', value: theme, url: baseURL! }]);
  await page.goto('/en/watches');
  const { metas, canvas } = await browserBar(page);
  expect(metas).toHaveLength(1);
  expect(metas[0].media).toBeNull();
  expect(await resolved(page, metas[0].content)).toBe(await resolved(page, canvas));
});

test('changing the theme repaints the browser bar with the new page colour', async ({ page, baseURL }) => {
  await page.context().addCookies([{ name: 'bt-theme', value: 'light', url: baseURL! }]);
  await page.goto('/en/settings');
  const before = await browserBar(page);
  await page.locator('.bt-settings-themes button').nth(1).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const after = await browserBar(page);
  expect(after.metas).toHaveLength(1);
  expect(await resolved(page, after.metas[0].content)).toBe(await resolved(page, after.canvas));
  expect(await resolved(page, after.metas[0].content)).not.toBe(await resolved(page, before.metas[0].content));
});

/**
 * A browser fetches the install manifest and the icons again each time a new
 * link for them enters the page, so these links are drawn once by the root
 * layout and must be the very same nodes after any page change inside the site.
 * Checking the nodes holds in every browser, including ones that never fetch a
 * manifest at all.
 */
test('the install manifest and icon links stay the same nodes across page changes inside the site', async ({ page }) => {
  // The front of the site is Watches; the bare language address only redirects there.
  await page.goto('/en/watches');
  await page.evaluate(() => {
    const marked = document.head.querySelectorAll('link[rel="manifest"], link[rel="icon"], link[rel="apple-touch-icon"], meta[name="theme-color"]');
    (window as unknown as { __siteHead: Element[] }).__siteHead = Array.from(marked);
  });
  const away = await page.locator('nav a[href^="/en/"]:not([href="/en/watches"]):visible').first().getAttribute('href');
  expect(away).toBeTruthy();
  for (const href of [away!, '/en/watches']) {
    await page.locator(`a[href="${href}"]:visible`).first().click();
    await expect(page).toHaveURL(new RegExp(`${href}$`));
    await expect(page.locator('main')).toBeVisible();
  }
  const head = await page.evaluate(() => {
    const kept = (window as unknown as { __siteHead: Element[] }).__siteHead;
    const count = (selector: string) => document.head.querySelectorAll(selector).length;
    return {
      kept: kept.length, connected: kept.filter(node => node.isConnected).length,
      manifest: count('link[rel="manifest"]'), icon: count('link[rel="icon"]'), apple: count('link[rel="apple-touch-icon"]'), bar: count('meta[name="theme-color"]'),
      href: document.head.querySelector('link[rel="manifest"]')?.getAttribute('href'),
    };
  });
  expect(head).toEqual({ kept: 4, connected: 4, manifest: 1, icon: 1, apple: 1, bar: 1, href: '/en/manifest.webmanifest' });
});

test('a chosen theme keeps its browser bar colour after a page change inside the site', async ({ page, baseURL }) => {
  await page.context().addCookies([{ name: 'bt-theme', value: 'light', url: baseURL! }]);
  await page.goto('/en/settings');
  await page.locator('.bt-settings-themes button').nth(1).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.locator('a[href="/en/watches"]:visible').first().click();
  await expect(page).toHaveURL(/\/en\/watches$/);
  const { metas, canvas } = await browserBar(page);
  expect(metas).toHaveLength(1);
  expect(await resolved(page, metas[0].content)).toBe(await resolved(page, canvas));
});
