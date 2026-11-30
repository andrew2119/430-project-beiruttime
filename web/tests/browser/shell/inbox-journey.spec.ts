import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { chooseTheme, PREFERENCES } from '../fixtures/worst-case';
import en from '../../../features/inbox/en.json';
import ar from '../../../features/inbox/ar.json';

/**
 * The inbox: a signed-in buyer who has turned the optional notices off still receives the payment and
 * outbid notices with their actions, marks one read and clears both. Every request is answered here,
 * so nothing reaches the services.
 */

const api = '/api/web/v1', inbox = `${api}/communications/v1/inbox`;
const BUYER = '4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const session = {
  access_token: 'test-token', token_type: 'Bearer', expires_in: 900,
  account: { id: BUYER, email: 'buyer@example.test', display_name: 'Test Buyer' },
  principal: { actor: { subject_id: BUYER, session_id: 'session-1', organization_id: null }, roles: ['buyer'], permissions: [], organizations: [], organization_grants: [] },
  access_fingerprint: `fingerprint-${BUYER}`,
};
const notice = (id: string, kind: 'payment_required' | 'outbid', destination: string) => ({
  id, kind, resource_id: '70829304-0000-4000-8000-000000000009', resource_revision: 3,
  event_time: '2026-11-28T09:00:00Z', read_at: null as string | null, cleared_at: null as string | null,
  revision: 1, required: true, sample: false, destination,
});
const PAYMENT = '70829304-0000-4000-8000-000000000001', OUTBID = '70829304-0000-4000-8000-000000000002';
const SCREENS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }] as const;

type Write = { path: string; revision: number; key: string | undefined };

/** Signs the buyer in and keeps an inbox whose optional notices are switched off. */
async function serve(page: Page) {
  let items = [
    notice(PAYMENT, 'payment_required', '/buying?reservation_id=7c8d9e0f-1a2b-4c3d-8e4f-5a6b7c8d9e0f'),
    notice(OUTBID, 'outbid', '/watches/2b3c4d5e-6f70-4a81-9b2c-3d4e5f6a7b8c'),
  ];
  const writes: Write[] = [];
  await page.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url()), key = `${request.method()} ${url.pathname}`;
    const change = request.method() === 'POST' ? url.pathname.match(/\/communications\/v1\/inbox\/([^/]+)\/(read|clear)$/) : null;
    let body: unknown = key === `POST ${api}/identity/v1/accounts/refresh` ? session
      : key === `GET ${inbox}` ? { items, unread_count: items.filter(item => !item.read_at).length, total_count: items.length, next_cursor: null }
      : key === `GET ${inbox}/preferences` ? { optional_enabled: false, revision: 2 }
      : null;
    if (change) {
      const [, id, action] = change;
      writes.push({ path: `${action} ${id}`, revision: (request.postDataJSON() as { expected_revision: number }).expected_revision, key: request.headers()['idempotency-key'] });
      const found = items.find(item => item.id === id);
      if (found) {
        const next = { ...found, revision: found.revision + 1, ...(action === 'read' ? { read_at: '2026-11-28T10:00:00Z' } : { cleared_at: '2026-11-28T10:00:00Z' }) };
        items = action === 'clear' ? items.filter(item => item.id !== id) : items.map(item => item.id === id ? next : item);
        body = next;
      }
    }
    await route.fulfill({
      status: body ? 200 : 503, contentType: 'application/json',
      body: JSON.stringify(body ?? { error: { code: 'unavailable', request_id: 'inbox-journey' } }),
    });
  });
  return writes;
}

async function picture(page: Page, testInfo: TestInfo, name: string) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), { message: 'no sideways scroll' }).toBe(true);
  await testInfo.attach(name, { body: await page.screenshot({ animations: 'disabled', fullPage: true }), contentType: 'image/png' });
}

for (const viewport of SCREENS) for (const { locale, theme } of PREFERENCES) test.describe(`${viewport.width} wide in ${locale} ${theme}`, () => {
  test.use({ viewport });
  const words = locale === 'ar' ? ar : en;
  const tag = `${viewport.width}-${locale}-${theme}`;

  test(`reads and clears required notices with optional notices off in ${locale} ${theme}`, async ({ page, context, baseURL }, testInfo) => {
    await chooseTheme(context, baseURL!, theme);
    const writes = await serve(page);
    await page.goto(`/${locale}/inbox`);
    const main = page.getByRole('main');
    const card = (title: string) => main.locator('article').filter({ has: page.getByRole('heading', { level: 2, name: title, exact: true }) });
    const counts = (total: string, unread: string) => expect(main.getByText(new RegExp(`${words.total}: [${total}] · ${words.unread}: [${unread}]`))).toBeVisible();
    const payment = card(words.payment_required), outbid = card(words.outbid);

    await expect(main.getByRole('switch', { name: words.optionalNotices })).not.toBeChecked();
    await expect(payment.getByRole('button', { name: words.payNow, exact: true })).toBeEnabled();
    await expect(outbid.getByRole('button', { name: words.bidAgain, exact: true })).toBeEnabled();
    await expect(main.getByText(words.required, { exact: true })).toHaveCount(2);
    await counts('2٢', '2٢');
    await picture(page, testInfo, `inbox-new-${tag}`);

    await outbid.getByRole('button', { name: words.markRead, exact: true }).click();
    await expect(outbid.getByText(words.read, { exact: true })).toBeVisible();
    await expect(outbid.getByRole('button', { name: words.markRead, exact: true })).toHaveCount(0);
    await counts('2٢', '1١');
    await picture(page, testInfo, `inbox-read-${tag}`);

    await payment.getByRole('button', { name: words.clearNotice, exact: true }).click();
    await expect(payment).toHaveCount(0);
    await expect(outbid).toBeVisible();
    await counts('1١', '0٠');
    await picture(page, testInfo, `inbox-cleared-${tag}`);

    await outbid.getByRole('button', { name: words.clearNotice, exact: true }).click();
    await expect(main.getByText(words.emptyInbox, { exact: true })).toBeVisible();
    await counts('0٠', '0٠');
    await picture(page, testInfo, `inbox-empty-${tag}`);

    expect(writes.map(({ path, revision }) => [path, revision])).toEqual([[`read ${OUTBID}`, 1], [`clear ${PAYMENT}`, 1], [`clear ${OUTBID}`, 2]]);
    expect(new Set(writes.map(write => write.key)).size).toBe(3);
    expect(writes.every(write => !!write.key)).toBe(true);
  });
});
