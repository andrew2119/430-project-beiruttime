import { test, expect, type Locator, type Page } from '@playwright/test';
import { TRAY } from '../helpers/header-fold';

/**
 * With reduced motion the page header cannot fold frame by frame. Its open card
 * must move with the page, never sit over the content or its first row of
 * buttons, and pin only once it is condensed.
 */

async function openHeader(page: Page, path: string) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(path);
  const header = page.locator(`${TRAY} [data-sx-root="B"][data-sx-ready]`);
  await expect(header).toHaveCount(1);
  // Room to scroll, however little the page itself holds.
  await header.evaluate(node => {
    const room = document.createElement('div');
    room.style.blockSize = '2000px';
    node.parentElement!.append(room);
  });
  return header;
}
const reachOf = (header: Locator) => header.evaluate(node => parseFloat((node as HTMLElement).style.getPropertyValue('--sx-reach')) || 0);
const scrollTray = (page: Page, top: number) => page.locator(TRAY).evaluate((node, to) => node.scrollTo({ top: to, behavior: 'instant' }), top);
/** How far the header card reaches past the top of the block that follows it. */
const cover = (header: Locator) => header.evaluate(node =>
  node.querySelector('.hx-zone')!.getBoundingClientRect().bottom - node.nextElementSibling!.getBoundingClientRect().top);

for (const path of ['/en/auction-policy', '/en/settings']) {
  test(`${path} keeps the open header off the content while scrolling`, async ({ page }) => {
    const header = await openHeader(page, path);
    // Half way into the fold: the card is still open.
    await scrollTray(page, Math.floor(await reachOf(header) / 2));
    await expect(header).not.toHaveAttribute('data-sx-c');
    await expect.poll(() => cover(header)).toBeLessThanOrEqual(1);
  });
}

test('the condensed header pins once the fold has been scrolled past', async ({ page }) => {
  const header = await openHeader(page, '/en/settings');
  await expect.poll(() => reachOf(header)).toBeGreaterThan(1);
  await scrollTray(page, Math.ceil(await reachOf(header)) + 200);
  await expect(header).toHaveAttribute('data-sx-c');
  await expect.poll(() => header.evaluate(node => getComputedStyle(node).position)).toBe('sticky');
});

test('the settings side menu stays below the condensed header', async ({ page }) => {
  const header = await openHeader(page, '/en/settings');
  const menu = page.locator('.bt-settings-index');
  await expect(menu).toBeVisible();
  // The menu pins only while the sections beside it are taller than the window.
  await menu.evaluate(node => {
    const room = document.createElement('div');
    room.style.blockSize = '2000px';
    node.nextElementSibling!.append(room);
  });
  await expect.poll(() => reachOf(header)).toBeGreaterThan(1);
  await scrollTray(page, Math.ceil(await reachOf(header)) + 400);
  await expect(header).toHaveAttribute('data-sx-c');
  const first = menu.locator('.bt-button').first();
  await expect.poll(() => first.evaluate(node => {
    const box = node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + 2));
  })).toBe(true);
});
