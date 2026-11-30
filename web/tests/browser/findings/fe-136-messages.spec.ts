import { expect, test, type Page } from '@playwright/test';
import { listing, serveCatalog } from '../fixtures/catalog';
import { chooseTheme } from '../fixtures/worst-case';
import { shot } from '../visual/shot';

/**
 * Census row F40, from the 30 Nov guest walk: /messages and /messages/photos answered "not found".
 * A member now sees their conversations, reads one with its protected photo, writes in it and starts
 * one from a watch; a visitor is asked to sign in.
 */
const api = '/api/web/v1', messages = `${api}/communications/v1/messages/threads`;
const BUYER = '4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d', SELLER = '9a1b2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d';
const session = { access_token: 'test-token', token_type: 'Bearer', expires_in: 900, account: { id: BUYER, email: 'buyer@example.test', display_name: 'Test Buyer' }, principal: { actor: { subject_id: BUYER, session_id: 'session-1', organization_id: null }, roles: ['buyer', 'private_seller'], permissions: [], organizations: [], organization_grants: [] }, access_fingerprint: 'fingerprint-1' };
const thread = { id: 'l-watch-1-buyer', kind: 'listing', subject_id: 'watch-1', watch_id: 'watch-1', organization_id: null, revision: 3, source_revision: 1, quote_revision: null, policy_revision: 1, original_work_id: null, active_support: false, paid_held: false, context: { role: 'buyer', watch_title: 'Steel diver 1', counterpart: 'Hamra Time House' } };
// A small solid picture standing in for a member's watch photo.
const PHOTO = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAUAAAADwCAIAAAD+Tyo8AAACHUlEQVR42u3TQQ0AIAwAMZShCD3omYF9pwcR7LOkSRVccqsygKGWBGBgwMCAgcHAgIEBAwMGBgMDBgYMDAYGDAwYGDAwGBgwMGBgwMBgYMDAgIHBwICBAQMDBgYDAwYGDAwYGAwMGBgwMBgYMDBgYMDAYGDAwEDLwPdsYCgDg4EBAwMGBgMDBgYMDBgYDAwYGDAwGBgwMGBgwMBgYMDAgIEBA4OBAQMDBgYDAwYGDAwYGAwMGBgwMGBgMDBgYMDAYGDAwICBAQODgQEDAwYGA6sABgYMDBgYDAwYGDAwYGAwMGBgwMBgYMDAgIEBA4OBAQMDBgYMDAYGDAwYGAwMGBgwMGBgMDBgYMDAgIHBwICBAQODgQEDAwYGDAwGBgwMGBgMDBgYMDBgYDAwYGDAwICBwcCAgQEDg4EBAwMGBgwMBgYMDBgYMDAYGDAwYGAwMGBgwMCAgcHAgIEBAwMGBgMDBgYMDAYGDAwYGDAwGBgwMGBgMDBgYMDAgIHBwICBAQMDBgYDAwYGDAwGBgwMGBgwMBgYMDBgYMDAYGDAwICBwcCAgQEDAwYGAwMGBgwMBpYADAwYGDAwGBgwMGBgwMBgYMDAwO/AlQEMZWAwMGBgwMBgYMDAgIEBA4OBAQMDBgYDAwYGDAwYGAwMGBgwMGBgMDBgYMDAYGDAwICBAQODgQEDAwYGDAwGBgwMGBgMDBgYMDBgYDAwYGCgxQPIssiZCjlzHgAAAABJRU5ErkJggg==', 'base64');
const message = (sequence: number, mine: boolean, body: string, photo: object | null = null) => ({ sequence, actor_id: mine ? BUYER : SELLER, mine, body, sent_at: '2026-11-28T09:0' + sequence + ':00Z', preview: body, correction_required: false, photo });

async function serve(page: Page, signedIn = true) {
  const sent: Record<string, unknown>[] = [];
  const items = [message(1, true, 'Is the original box included?'), message(2, false, 'Yes, the box and papers come with it.', { id: 'photo-1', width: 320, height: 240 })];
  await page.route((url) => url.pathname.startsWith(`${api}/identity/`) || url.pathname.startsWith(messages), async (route) => {
    const request = route.request(), path = new URL(request.url()).pathname, method = request.method();
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === `${api}/identity/v1/accounts/refresh`) return signedIn ? json(session) : json({ error: { code: 'unauthorized', request_id: 'test' } }, 401);
    if (path === messages && method === 'GET') return json({ items: [thread], total: 1, next_cursor: null });
    if (path === messages) return json(thread);
    if (path === `${messages}/${thread.id}`) return json({ thread, items, total: items.length, next_cursor: null, unread: 0, blocked: [] });
    if (path === `${messages}/${thread.id}/status`) return json({ thread, blocked: [], counterpart: SELLER });
    // The picture is a member's only: without the sign-in it is refused.
    if (path === `${messages}/${thread.id}/photos/photo-1`) return request.headers().authorization === 'Bearer test-token'
      ? route.fulfill({ status: 200, contentType: 'image/png', body: PHOTO }) : json({ error: { code: 'unauthorized', request_id: 'test' } }, 401);
    if (path === `${messages}/${thread.id}/commands`) {
      const command = request.postDataJSON() as Record<string, string>;
      sent.push(command);
      items.push(message(items.length + 1, true, command.body));
      return json({ schema_version: 'communications.messages.v1', operation_id: command.operation_id, state: 'accepted', revision: thread.revision + 1, sequence: items.length });
    }
    return json({ error: { code: 'unavailable', request_id: 'test' } }, 503);
  });
  return sent;
}

const COPY = {
  en: { title: 'Messages · Beirut Time', open: 'Open conversation', draft: 'Your message', send: 'Send', photo: 'Watch photo', signIn: 'Sign in to see your messages', contact: 'Message the seller', reply: 'Thank you, I will take it.' },
  ar: { title: 'الرسائل · بيروت تايم', open: 'افتح المحادثة', draft: 'رسالتك', send: 'إرسال', photo: 'صورة الساعة', signIn: 'سجّل الدخول لعرض رسائلك', contact: 'راسل البائع', reply: 'شكراً، سآخذها.' },
} as const;
const SCREENS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }] as const;

for (const locale of ['en', 'ar'] as const) for (const screen of SCREENS) {
  const t = COPY[locale];

  test(`a member reads and writes a private conversation (${locale}, ${screen.width} wide)`, async ({ page, context, baseURL }) => {
    await page.setViewportSize(screen);
    await chooseTheme(context, baseURL!, 'light');
    const sent = await serve(page);
    await page.goto(`/${locale}/messages`);
    await expect(page).toHaveTitle(t.title);
    await expect(page.getByRole('link', { name: t.open })).toBeVisible();
    await shot(page, `census-f40-messages-list-${locale}-${screen.width}`);

    await page.getByRole('link', { name: t.open }).click();
    await expect(page).toHaveURL(new RegExp(`/${locale}/messages\\?conversation=${thread.id}`));
    await expect(page.getByText('Yes, the box and papers come with it.')).toBeVisible();
    await expect(page.getByRole('img', { name: t.photo })).toBeVisible();
    await page.getByRole('textbox', { name: t.draft }).fill(t.reply);
    await page.getByRole('button', { name: t.send, exact: true }).click();
    await expect(page.locator('.messages-bubble').filter({ hasText: t.reply })).toBeVisible();
    await expect(page.getByRole('textbox', { name: t.draft })).toHaveValue('');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: 'send', body: t.reply, expected_revision: 3, source_revision: 1, quote_revision: null, policy_revision: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await shot(page, `census-f40-messages-conversation-${locale}-${screen.width}`);
  });

  test(`a visitor is asked to sign in for messages (${locale}, ${screen.width} wide)`, async ({ page }) => {
    await page.setViewportSize(screen);
    await serve(page, false);
    // The old photo address now leads to the same place.
    await page.goto(`/${locale}/messages/photos`);
    await expect(page).toHaveURL(new RegExp(`/${locale}/messages$`));
    await expect(page.getByRole('heading', { name: t.signIn })).toBeVisible();
    await shot(page, `census-f40-messages-signed-out-${locale}-${screen.width}`);
  });

  test(`a member starts a conversation from a watch (${locale}, ${screen.width} wide)`, async ({ page }) => {
    await page.setViewportSize(screen);
    await serveCatalog(page, [listing(1)]);
    await serve(page);
    await page.goto(`/${locale}/watches/watch-1`);
    const contact = page.getByRole('button', { name: t.contact });
    await contact.scrollIntoViewIfNeeded();
    await shot(page, `census-f40-messages-watch-${locale}-${screen.width}`);
    const asked = page.waitForRequest((request) => request.method() === 'POST' && new URL(request.url()).pathname === messages);
    await contact.click();
    expect((await asked).postDataJSON()).toEqual({ kind: 'listing', subject_id: 'watch-1' });
    await expect(page).toHaveURL(new RegExp(`/${locale}/messages\\?conversation=${thread.id}`));
    await expect(page.locator('.messages-bubble')).toHaveCount(2);
  });

  test(`an order page link opens that sale's conversation (${locale}, ${screen.width} wide)`, async ({ page }) => {
    await page.setViewportSize(screen);
    await serve(page);
    const asked = page.waitForRequest((request) => request.method() === 'POST' && new URL(request.url()).pathname === messages);
    await page.goto(`/${locale}/messages?order=order-1`);
    expect((await asked).postDataJSON()).toEqual({ kind: 'order', subject_id: 'order-1' });
    await expect(page).toHaveURL(new RegExp(`/${locale}/messages\\?conversation=${thread.id}`));
    await expect(page.locator('.messages-bubble')).toHaveCount(2);
  });
}
