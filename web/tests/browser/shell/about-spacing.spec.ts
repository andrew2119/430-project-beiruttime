import { test, expect } from '@playwright/test';

/** The About page reads as three short paragraphs and a way home, each with air around it, not one block of lines. */
for (const locale of ['en', 'ar'] as const) {
  test(`the about page spaces its paragraphs and sets its way home apart in ${locale}`, async ({ page }) => {
    await page.goto(`/${locale}/about`);
    const card = page.locator('.bt-page-body .bt-card');
    const paragraphs = card.locator('p.bt-text');
    await expect(paragraphs).toHaveCount(3);
    const home = card.getByRole('link', { name: locale === 'ar' ? 'العودة إلى الرئيسية' : 'Return home', exact: true });
    await expect(home).toBeVisible();
    const boxes = [];
    for (let i = 0; i < 3; i += 1) boxes.push((await paragraphs.nth(i).boundingBox())!);
    const link = (await home.boundingBox())!;
    expect(boxes[1].y - (boxes[0].y + boxes[0].height), 'between the first and second paragraph').toBeGreaterThanOrEqual(8);
    expect(boxes[2].y - (boxes[1].y + boxes[1].height), 'between the second and third paragraph').toBeGreaterThanOrEqual(8);
    expect(link.y - (boxes[2].y + boxes[2].height), 'between the last paragraph and the way home').toBeGreaterThanOrEqual(12);
  });
}
