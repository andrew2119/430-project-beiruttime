import { expect, test } from '@playwright/test';

/**
 * Every page, the missing-page answer included, names the site's own tab icon, and that
 * icon resolves: a real PNG of the site's mark, square and drawn, never the framework's
 * starter icon or a broken image.
 */

for (const path of ['/en', '/ar', '/en/watches', '/en/settings', '/en/help', '/en/not-a-page']) {
  test(`${path} names the site's tab icon, and it resolves`, async ({ page, request }) => {
    await page.goto(path);
    if (/^\/(en|ar)$/.test(path)) await page.waitForURL(`**${path}/watches`);
    const icons = await page.locator('link[rel~="icon"]').evaluateAll((links) => links.map((link) => (link as HTMLLinkElement).href));
    expect(icons, 'the page names one tab icon').toHaveLength(1);
    const [icon] = icons;
    expect(new URL(icon).pathname).toBe('/icons/bt-192.png');
    const answer = await request.get(icon);
    expect(answer.status(), icon).toBe(200);
    expect(answer.headers()['content-type']).toBe('image/png');
    const drawn = await page.evaluate(async (url) => {
      const image = new Image();
      await new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = () => reject(new Error('the icon does not decode')); image.src = url; });
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0, 64, 64);
      const data = context.getImageData(0, 0, 64, 64).data;
      let opaque = 0;
      const colours = new Set<number>();
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] > 128) opaque++;
        colours.add((data[i] >> 4) << 8 | (data[i + 1] >> 4) << 4 | (data[i + 2] >> 4));
      }
      return { width: image.naturalWidth, height: image.naturalHeight, coverage: opaque / (64 * 64), colours: colours.size };
    }, icon);
    expect(drawn.width, 'the icon is 192 square').toBe(192);
    expect(drawn.height).toBe(192);
    expect(drawn.coverage, 'the icon is drawn, not blank').toBeGreaterThan(0.05);
    expect(drawn.colours, 'the icon holds the mark, not one flat colour').toBeGreaterThan(1);
  });
}
