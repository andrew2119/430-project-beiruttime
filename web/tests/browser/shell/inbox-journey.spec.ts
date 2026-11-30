import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { chooseTheme, PREFERENCES } from '../fixtures/worst-case';
import { settleAtRest } from '../visual/at-rest';
import en from '../../../features/inbox/en.json';
import ar from '../../../features/inbox/ar.json';

/**
 * The inbox: with the optional notices switched off, a signed-in buyer still sees the payment and
 * outbid notices with their actions, marks one read and clears both. Every request is answered here,
 * so nothing reaches the services, and which notices a preference may hold back is the service's own
 * rule, not shown here.
 */

const api = '/api/web/v1', inbox = `${api}/communications/v1/inbox`;
const BUYER = '4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const session = {
  access_token: 'test-token', token_type: 'Bearer', expires_in: 900,
  account: { id: BUYER, email: 'buyer@example.test', display_name: 'Test Buyer' },
  principal: { actor: { subject_id: BUYER, session_id: 'session-1', organization_id: null }, roles: ['buyer'], permissions: [], organizations: [], organization_grants: [] },
  access_fingerprint: `fingerprint-${BUYER}`,
};
const notice = (id: string, kind: 'payment_required' | 'outbid') => ({
  id, kind, resource_id: '70829304-0000-4000-8000-000000000009', resource_revision: 3,
  event_time: '2026-11-28T09:00:00Z', read_at: null as string | null, cleared_at: null as string | null,
  revision: 1, required: true, sample: false, destination: `/v1/inbox/${id}/destination`,
});
const PAYMENT = '70829304-0000-4000-8000-000000000001', OUTBID = '70829304-0000-4000-8000-000000000002';
const SCREENS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }] as const;

/** What the service accepts as an operation key. */
const OPERATION_KEY = /^[A-Za-z0-9_-]{8,128}$/;

type Write = { path: string; revision: number; key: string | undefined };

/** Signs the buyer in and keeps an inbox whose optional notices are switched off. */
async function serve(page: Page) {
  // Newest first, then the higher id where the times match, which is how the service lists them.
  let items = [notice(OUTBID, 'outbid'), notice(PAYMENT, 'payment_required')];
  const writes: Write[] = [];
  await page.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url()), key = `${request.method()} ${url.pathname}`;
    // The inbox answers only the signed-in buyer, at its own addresses.
    const signedIn = request.headers().authorization === `Bearer ${session.access_token}`;
    const change = signedIn && request.method() === 'POST' && url.pathname.startsWith(`${inbox}/`)
      ? url.pathname.slice(inbox.length + 1).match(/^([^/]+)\/(read|clear)$/) : null;
    let body: unknown = key === `POST ${api}/identity/v1/accounts/refresh` ? session
      : !signedIn ? null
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

/** Waits until the cards and the page buttons stay where they are, so no picture shows a list mid-move. */
async function settled(page: Page) {
  let before = '';
  await expect.poll(async () => {
    const now = await page.getByRole('main').locator('article, nav button').evaluateAll(nodes => JSON.stringify(nodes.map(node => node.getBoundingClientRect().toJSON())));
    const still = now === before;
    before = now;
    return still;
  }, { message: 'the list has stopped moving', intervals: [400] }).toBe(true);
}

async function picture(page: Page, testInfo: TestInfo, name: string, pending: string) {
  await expect(page.getByRole('main').getByText(pending, { exact: true })).toHaveCount(0);
  // Fonts first: a late face changes line wrapping, so nothing is judged at rest before it.
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.getByRole('main').evaluate(main => {
    for (let node: Element | null = main; node; node = node.parentElement) node.scrollTop = 0;
  });
  await settleAtRest(page);
  await settled(page);
  // The main area owns the page's scrolling, so it is held to the screen as well as the document.
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth
    && document.querySelector('main')!.scrollWidth <= document.querySelector('main')!.clientWidth + 1), { message: 'no sideways scroll' }).toBe(true);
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
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const main = page.getByRole('main');
    const card = (title: string) => main.locator('article').filter({ has: page.getByRole('heading', { level: 2, name: title, exact: true }) });
    const digit = (count: number) => (locale === 'ar' ? '٠١٢' : '012')[count];
    const counts = (total: number, unread: number) =>
      expect(main.getByText(`${words.total}: ${digit(total)} · ${words.unread}: ${digit(unread)}`, { exact: true })).toBeVisible();
    const payment = card(words.payment_required), outbid = card(words.outbid);

    // Enabled first: the switch also reads as off while the preference has not loaded.
    const optional = main.getByRole('switch', { name: words.optionalNotices });
    await expect(optional).toBeEnabled();
    await expect(optional).not.toBeChecked();
    await expect(payment.getByRole('button', { name: words.payNow, exact: true })).toBeEnabled();
    await expect(outbid.getByRole('button', { name: words.bidAgain, exact: true })).toBeEnabled();
    await expect(main.getByText(words.required, { exact: true })).toHaveCount(2);
    await counts(2, 2);
    await picture(page, testInfo, `inbox-new-${tag}`, words.pending);

    await outbid.getByRole('button', { name: words.markRead, exact: true }).click();
    await expect(outbid.getByText(words.read, { exact: true })).toBeVisible();
    await expect(outbid.getByRole('button', { name: words.markRead, exact: true })).toHaveCount(0);
    await counts(2, 1);
    await picture(page, testInfo, `inbox-read-${tag}`, words.pending);

    await payment.getByRole('button', { name: words.clearNotice, exact: true }).click();
    await expect(payment).toHaveCount(0);
    await expect(outbid).toBeVisible();
    await counts(1, 0);
    await picture(page, testInfo, `inbox-cleared-${tag}`, words.pending);

    await outbid.getByRole('button', { name: words.clearNotice, exact: true }).click();
    await expect(main.getByText(words.emptyInbox, { exact: true })).toBeVisible();
    await counts(0, 0);
    await picture(page, testInfo, `inbox-empty-${tag}`, words.pending);

    expect(writes.map(({ path, revision }) => [path, revision])).toEqual([[`read ${OUTBID}`, 1], [`clear ${PAYMENT}`, 1], [`clear ${OUTBID}`, 2]]);
    expect(new Set(writes.map(write => write.key)).size).toBe(3);
    for (const write of writes) expect(write.key).toMatch(OPERATION_KEY);
  });
});
