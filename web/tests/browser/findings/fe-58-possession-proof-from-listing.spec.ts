import { expect, test } from '@playwright/test';
import { answerWith, chooseTheme, localePath, PREFERENCES } from '../fixtures/worst-case';
import ar from '../../../features/identity/ar.json';
import en from '../../../features/identity/en.json';

/**
 * Start possession proof opens the proof with this listing's reference filled in. While the proof
 * step is not running yet (it answers 404 or 503), the page says so plainly, sends nothing and marks
 * no field as wrong; the photo field takes JPEG as well as PNG, and a JPEG goes to the listing review
 * redrawn as the PNG it takes (8-bit, not indexed, not interlaced) with the code just issued.
 */
const COPY = { en, ar } as const;
const ACCOUNT = '0f6d3b2a-9c41-4e7a-b8d5-3a2c1e0f9b84';
const LISTING_ID = '3b9e1d7c-2a4f-4c86-9e15-8d7f6a5b4c32';

const SESSION = {
  access_token: 'sample-access', token_type: 'Bearer', expires_in: 300,
  account: { id: ACCOUNT, email: 'rami.haddad@example.com', display_name: 'Rami Haddad' },
  principal: {
    actor: { subject_id: ACCOUNT, session_id: 'sample-session', organization_id: null },
    roles: ['private_seller'], permissions: ['identity.listings.publish'], organizations: [], organization_grants: [],
  },
  access_fingerprint: 'sample-personal',
};

const APPROVED = {
  application: {
    id: 'c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f', subject_id: ACCOUNT, revision: 2, status: 'approved',
    identity_name: 'Rami Haddad', contact: 'rami.haddad@example.com', payout_reference: 'Bank account ending 4821', reason: '',
    created_at: '2026-11-02T09:00:00Z', updated_at: '2026-11-04T12:30:00Z',
  },
};

for (const { locale, theme } of PREFERENCES) {
  for (const status of [404, 503]) {
    test(`the proof opens for the listing and explains a ${status} in ${locale} ${theme}`, async ({ page, context, baseURL }) => {
      const t = COPY[locale];
      await chooseTheme(context, baseURL!, theme);
      await answerWith(page, '/api/web/v1/identity/v1/accounts/refresh', SESSION);
      await answerWith(page, '/api/web/v1/identity/v1/private-seller/applications/me', APPROVED);
      await answerWith(page, `/api/web/v1/identity/v1/listing-reviews/${LISTING_ID}`, { error: { code: 'unavailable', request_id: '' } }, status);
      await page.goto(localePath(locale, `/seller/verification?listing=${LISTING_ID}#possession`));
      await expect(page.getByLabel(t.listingReference)).toHaveValue(LISTING_ID);
      await expect(page.getByRole('alert').filter({ hasText: t.stepUnavailable })).toBeVisible();
      await expect(page.locator('#possession').locator('..').locator('[aria-invalid="true"]')).toHaveCount(0);
      await expect(page.getByRole('button', { name: t.submitProof })).toHaveCount(0);
    });
  }

  test(`a JPEG photo is sent as a PNG the review takes in ${locale} ${theme}`, async ({ page, context, baseURL }) => {
    const t = COPY[locale];
    await chooseTheme(context, baseURL!, theme);
    await answerWith(page, '/api/web/v1/identity/v1/accounts/refresh', SESSION);
    await answerWith(page, '/api/web/v1/identity/v1/private-seller/applications/me', APPROVED);
    let issued = false;
    const sent: { body?: Record<string, unknown> } = {};
    await page.route((url) => url.pathname === `/api/web/v1/identity/v1/listing-reviews/${LISTING_ID}`, (route) => route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify(sent.body
        ? { revision: 2, state: 'pending', can_issue: false, can_submit: false }
        : issued
        ? { revision: 1, state: 'issued', can_issue: false, can_submit: true, expires_at: '2030-01-01T00:00:00Z' }
        : { revision: 0, state: 'required', can_issue: true, can_submit: false }),
    }));
    await page.route((url) => url.pathname === `/api/web/v1/identity/v1/listing-reviews/${LISTING_ID}/submissions`, (route) => {
      sent.body = route.request().postDataJSON() as Record<string, unknown>;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ revision: 2, state: 'pending' }) });
    });
    await page.route((url) => url.pathname === `/api/web/v1/identity/v1/listing-reviews/${LISTING_ID}/challenges`, (route) => {
      issued = true;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ revision: 1, state: 'issued', challenge_id: 'a7b6c5d4-e3f2-4a1b-9c8d-7e6f5a4b3c2d', code: '482913' }) });
    });
    await page.goto(localePath(locale, `/seller/verification?listing=${LISTING_ID}#possession`));
    await page.getByRole('button', { name: t.issueProof }).click();
    const photo = page.getByLabel(t.privatePhoto);
    await expect(photo).toHaveAttribute('accept', /image\/jpeg/);
    // A real, decodable JPEG, drawn by the browser itself: a watch face on a strap-coloured ground.
    const jpeg = await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 640; canvas.height = 480;
      const draw = canvas.getContext('2d')!;
      draw.fillStyle = '#6b4f2a'; draw.fillRect(0, 0, 640, 480);
      draw.fillStyle = '#f2ede4'; draw.beginPath(); draw.arc(320, 240, 150, 0, Math.PI * 2); draw.fill();
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
      return Array.from(new Uint8Array(await blob!.arrayBuffer()));
    });
    expect(jpeg.slice(0, 3)).toEqual([0xff, 0xd8, 0xff]);
    await photo.setInputFiles({ name: 'speedmaster.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(jpeg) });
    await page.getByRole('checkbox', { name: t.safePhoto }).click();
    await page.getByRole('checkbox', { name: t.syntheticPhoto }).click();
    await page.getByRole('button', { name: t.submitProof }).click();
    await expect(page.getByRole('status').filter({ hasText: t.proof_pending })).toBeVisible();
    expect(sent.body).toMatchObject({ revision: 1, challenge_id: 'a7b6c5d4-e3f2-4a1b-9c8d-7e6f5a4b3c2d', code: '482913' });
    const bytes = Buffer.from(String(sent.body?.photo_base64), 'base64');
    // The listing review's own PNG rule: signature, IHDR first, 8-bit grey/colour/alpha, no interlace.
    expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(bytes.subarray(12, 16).toString('latin1')).toBe('IHDR');
    expect(bytes.readUInt32BE(16) * bytes.readUInt32BE(20)).toBeLessThanOrEqual(4_000_000);
    expect(bytes[24]).toBe(8);
    expect([0, 2, 4, 6]).toContain(bytes[25]);
    expect(bytes[28]).toBe(0);
    await expect(page.locator('#possession').locator('..').getByRole('alert')).toHaveCount(0);
  });
}
