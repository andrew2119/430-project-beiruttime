import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { chooseTheme, PREFERENCES } from '../fixtures/worst-case';
import { copy } from '../../../features/browser-push/copy';
import en from '../../../features/inbox/en.json';
import ar from '../../../features/inbox/ar.json';

/**
 * Notifications on a device: a signed-in buyer reaches the page from the inbox, connects the device,
 * removes it and connects it again, while refusal or a failed save leaves the inbox notice where it
 * was. The browser's permission and subscription are stand-ins and every request is answered here,
 * so nothing reaches the services or a push provider.
 */

const api = '/api/web/v1', inbox = `${api}/communications/v1/inbox`, push = `${api}/communications/v1/browser-push`;
const BUYER = '4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const session = {
  access_token: 'test-token', token_type: 'Bearer', expires_in: 900,
  account: { id: BUYER, email: 'buyer@example.test', display_name: 'Test Buyer' },
  principal: { actor: { subject_id: BUYER, session_id: 'session-1', organization_id: null }, roles: ['buyer'], permissions: [], organizations: [], organization_grants: [] },
  access_fingerprint: `fingerprint-${BUYER}`,
};
const notice = {
  id: '60718293-0000-4000-8000-000000000001', kind: 'outbid', resource_id: '60718293-0000-4000-8000-000000000009', resource_revision: 3,
  event_time: '2026-11-28T09:00:00Z', read_at: null, cleared_at: null, revision: 1, required: true, sample: false,
  destination: '/auctions/60718293-0000-4000-8000-000000000009',
};
const SCREENS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }] as const;

type Sent = { operation_id: string; device_id: string; action: 'opt_in' | 'revoke' | 'rebind'; subscription: unknown };

/** Signs the buyer in, answers the inbox and keeps one device; `fail` turns saving into an outage. */
async function serve(page: Page) {
  const kept = { state: 'unbound', revision: 0, fail: false, refuse: '', delivery: '' as '' | 'on' | 'off', sent: [] as Sent[] };
  await page.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url()), key = `${request.method()} ${url.pathname}`;
    let body: unknown = key === `POST ${api}/identity/v1/accounts/refresh` ? session
      : key === `GET ${inbox}` ? { items: [notice], unread_count: 1, total_count: 1, next_cursor: null }
      : key === `GET ${inbox}/preferences` ? { optional_enabled: true, revision: 1 }
      : key === `GET ${push}/config` ? { application_server_key: 'BJ-synthetic-key', ...(kept.delivery ? { delivery: kept.delivery } : {}) }
      : url.pathname.startsWith(`${push}/devices/`) ? { state: kept.state, revision: kept.revision }
      : null;
    if (key === `POST ${push}/devices`) {
      const sent = request.postDataJSON() as Sent;
      kept.sent.push(sent);
      if (kept.refuse) return route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: { code: kept.refuse, request_id: 'device-test' } }) });
      if (!kept.fail) {
        kept.state = sent.action === 'revoke' ? 'revoked' : 'active';
        kept.revision += 1;
        body = { schema_version: 'browser-push.v1', operation_id: sent.operation_id, device_id: sent.device_id, state: kept.state, revision: kept.revision };
      }
    }
    await route.fulfill({
      status: body ? 200 : 503, contentType: 'application/json',
      body: JSON.stringify(body ?? { error: { code: 'unavailable', request_id: 'device-test' } }),
    });
  });
  return kept;
}

/** Stands in for the browser's permission question, its page worker and its push subscription. */
const browserAnswers = (page: Page, permission: NotificationPermission) => page.addInitScript(answer => {
  Notification.requestPermission = async () => answer;
  const subscription = { toJSON: () => ({ endpoint: 'https://push.example.test/device', keys: { p256dh: 'key', auth: 'secret' } }) };
  const registration = { active: {}, pushManager: { getSubscription: async () => null, subscribe: async () => subscription }, unregister: async () => true };
  Object.defineProperty(navigator.serviceWorker, 'getRegistration', { configurable: true, value: async () => registration });
}, permission);

async function picture(page: Page, testInfo: TestInfo, name: string) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), { message: 'no sideways scroll' }).toBe(true);
  await testInfo.attach(name, { body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png' });
}

for (const viewport of SCREENS) for (const { locale, theme } of PREFERENCES) test.describe(`${viewport.width} wide in ${locale} ${theme}`, () => {
  test.use({ viewport });
  const words = locale === 'ar' ? ar : en, device = copy[locale === 'ar' ? 'ar' : 'en'];
  const tag = `${viewport.width}-${locale}-${theme}`;

  test(`connects, removes and reconnects this device in ${locale} ${theme}`, async ({ page, context, baseURL }, testInfo) => {
    await chooseTheme(context, baseURL!, theme);
    await browserAnswers(page, 'granted');
    const kept = await serve(page);
    await page.goto(`/${locale}/inbox`);
    const way = page.getByRole('link', { name: words.deviceNotices, exact: true });
    await expect(way).toBeVisible();
    await picture(page, testInfo, `device-notices-inbox-${tag}`);
    await way.click();
    await expect(page).toHaveURL(new RegExp(`/${locale}/notification-devices$`));
    const main = page.getByRole('main');
    const enable = main.getByRole('button', { name: device.enable, exact: true });
    const remove = main.getByRole('button', { name: device.revoke, exact: true });
    await expect(main.getByText(device.unbound, { exact: true })).toBeVisible();
    await expect(remove).toBeDisabled();
    // This site has not switched sending on, so the page says so.
    await expect(main.getByText(device.note, { exact: true })).toBeVisible();
    await picture(page, testInfo, `device-notices-unbound-${tag}`);

    await enable.click();
    await expect(main.getByText(device.active, { exact: true })).toBeVisible();
    await expect(main.getByText(device.saved, { exact: true })).toBeVisible();
    await expect(enable).toBeDisabled();
    await picture(page, testInfo, `device-notices-connected-${tag}`);

    await remove.click();
    await expect(main.getByText(device.revoked, { exact: true })).toBeVisible();
    await picture(page, testInfo, `device-notices-removed-${tag}`);

    await enable.click();
    await expect(main.getByText(device.active, { exact: true })).toBeVisible();
    expect(kept.sent.map(sent => sent.action)).toEqual(['opt_in', 'revoke', 'rebind']);
    expect(new Set(kept.sent.map(sent => sent.device_id)).size).toBe(1);
    expect(kept.sent[1].subscription).toBeNull();
  });

  test(`says alerts are on and drops the permission hint once connected in ${locale} ${theme}`, async ({ page, context, baseURL }, testInfo) => {
    await chooseTheme(context, baseURL!, theme);
    await browserAnswers(page, 'granted');
    const kept = await serve(page);
    kept.delivery = 'on';
    await page.goto(`/${locale}/notification-devices`);
    const main = page.getByRole('main');
    await expect(main.getByText(device.noteOn, { exact: true })).toBeVisible();
    await expect(main.getByText(device.note, { exact: true })).toHaveCount(0);
    await expect(main.getByText(device.ready, { exact: true })).toBeVisible();
    await main.getByRole('button', { name: device.enable, exact: true }).click();
    await expect(main.getByText(device.active, { exact: true })).toBeVisible();
    // After a reload the connected device no longer says the browser will ask for permission.
    await page.reload();
    await expect(main.getByText(device.active, { exact: true })).toBeVisible();
    await expect(main.getByText(device.noteOn, { exact: true })).toBeVisible();
    await expect(main.getByText(device.ready, { exact: true })).toHaveCount(0);
    await picture(page, testInfo, `device-notices-alerts-on-${tag}`);
  });

  test(`a refused permission leaves the notice in the inbox in ${locale} ${theme}`, async ({ page, context, baseURL }, testInfo) => {
    await chooseTheme(context, baseURL!, theme);
    await browserAnswers(page, 'denied');
    const kept = await serve(page);
    await page.goto(`/${locale}/notification-devices`);
    const main = page.getByRole('main');
    await main.getByRole('button', { name: device.enable, exact: true }).click();
    await expect(main.getByText(device.denied, { exact: true })).toBeVisible();
    expect(kept.sent).toEqual([]);
    await picture(page, testInfo, `device-notices-refused-${tag}`);
    await main.getByRole('link', { name: device.inbox, exact: true }).click();
    await expect(page.getByRole('heading', { level: 2, name: words.outbid, exact: true })).toBeVisible();
  });

  for (const [answer, line] of [['forbidden', 'refused'], ['unsupported_push_service', 'unsupported']] as const)
    test(`a site refusal (${answer}) is not shown as a refused permission in ${locale} ${theme}`, async ({ page, context, baseURL }, testInfo) => {
      await chooseTheme(context, baseURL!, theme);
      await browserAnswers(page, 'granted');
      const kept = await serve(page);
      kept.refuse = answer;
      await page.goto(`/${locale}/notification-devices`);
      const main = page.getByRole('main');
      const enable = main.getByRole('button', { name: device.enable, exact: true });
      await enable.click();
      await expect(main.getByText(device[line], { exact: true })).toBeVisible();
      await expect(main.getByText(device.denied, { exact: true })).toHaveCount(0);
      await expect(enable).toBeEnabled();
      expect(kept.sent).toHaveLength(1);
      await picture(page, testInfo, `device-notices-site-${line}-${tag}`);
    });

  test(`a failed save keeps the same action and the inbox notice in ${locale} ${theme}`, async ({ page, context, baseURL }, testInfo) => {
    await chooseTheme(context, baseURL!, theme);
    await browserAnswers(page, 'granted');
    const kept = await serve(page);
    kept.fail = true;
    await page.goto(`/${locale}/notification-devices`);
    const main = page.getByRole('main');
    await main.getByRole('button', { name: device.enable, exact: true }).click();
    const again = main.getByRole('button', { name: device.retry, exact: true });
    await expect(main.getByText(device.pending, { exact: true })).toBeVisible();
    await expect(again).toBeEnabled();
    await picture(page, testInfo, `device-notices-pending-${tag}`);
    kept.fail = false;
    await again.click();
    await expect(main.getByText(device.active, { exact: true })).toBeVisible();
    expect(new Set(kept.sent.map(sent => sent.operation_id)).size).toBe(1);
    await main.getByRole('link', { name: device.inbox, exact: true }).click();
    await expect(page.getByRole('heading', { level: 2, name: words.outbid, exact: true })).toBeVisible();
    await expect(page.getByText(words.required, { exact: true })).toBeVisible();
  });
});
