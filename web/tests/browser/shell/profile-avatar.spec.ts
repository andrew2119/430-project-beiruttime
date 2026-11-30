import { test, expect } from '@playwright/test';

/**
 * The footer avatar shows initials with no image request when there is no picture,
 * and keeps a 28px circle in both reading directions.
 */

for (const locale of ['en', 'ar'] as const) {
  test(`a visitor's footer avatar in ${locale} draws initials and asks for no image`, async ({ page }) => {
    const images: string[] = [];
    page.on('request', request => { if (request.resourceType() === 'image') images.push(request.url()); });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/${locale}/watches`);
    const avatar = page.locator('.bt-shell-rail .bt-profile-identity .bt-avatar');
    await expect(avatar).toBeVisible();
    await expect(avatar.locator('img')).toHaveCount(0);
    await expect(avatar.locator('.bt-avatar-initials')).toBeVisible();
    const box = (await avatar.boundingBox())!;
    expect([box.width, box.height]).toEqual([28, 28]);
    expect(images.filter(url => url.includes('avatar'))).toEqual([]);
  });
}
