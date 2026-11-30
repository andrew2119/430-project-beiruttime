import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { chooseTheme, PREFERENCES } from '../fixtures/worst-case';
import en from '../../../features/inbox/en.json';
import ar from '../../../features/inbox/ar.json';
import { emailCopy } from '../../../features/inbox/email-copy';

/**
 * Email notices: each notice of a signed-in buyer's inbox reads as a sample email in English and in
 * Arabic, says it was not sent, and opens the record it is about. Every request is answered here, so
 * nothing reaches the services.
 */

const api = '/api/web/v1', inbox = `${api}/communications/v1/inbox`;
const BUYER = '4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d';
const session = {
  access_token: 'test-token', token_type: 'Bearer', expires_in: 900,
  account: { id: BUYER, email: 'buyer@example.test', display_name: 'Test Buyer' },
  principal: { actor: { subject_id: BUYER, session_id: 'session-1', organization_id: null }, roles: ['buyer'], permissions: [], organizations: [], organization_grants: [] },
  access_fingerprint: `fingerprint-${BUYER}`,
};
const RESERVATION = '7c8d9e0f-1a2b-4c3d-8e4f-5a6b7c8d9e0f';
const KINDS = ['payment_required', 'outbid', 'quote_ready', 'case_update'] as const;
const NOTICES = KINDS.map((kind, index) => ({
  id: `70829304-0000-4000-8000-00000000000${index + 1}`, kind, resource_id: '70829304-0000-4000-8000-000000000009',
  resource_revision: 3, event_time: '2026-11-28T09:00:00Z', read_at: null, cleared_at: null, revision: 1,
  required: kind !== 'quote_ready', sample: kind === 'quote_ready', destination: '/buying',
}));
const SCREENS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }] as const;
/** What each email must say, written out here so that changed page wording cannot pass unnoticed. */
const SENT = {
  en: {
    notSent: 'Sample email, not sent',
    closing: 'Sign in to see the current record. This message gives no permission and confirms no payment.',
    payment_required: 'A payment was requested on your reservation.', outbid: 'Another bid went higher than yours.',
    quote_ready: 'A fee preview was prepared for you.',
    case_update: 'A case or review you take part in received an update.', caseSubject: 'A case has an update',
  },
  ar: {
    notSent: 'رسالة تجريبية لم تُرسل',
    closing: 'سجّل الدخول لمراجعة السجل الحالي. لا تمنح هذه الرسالة أي صلاحية ولا تؤكّد أي دفع.',
    payment_required: 'طُلبت دفعة على حجزك.', outbid: 'قُدّمت مزايدة أعلى من مزايدتك.', quote_ready: 'أُعدّت لك معاينة رسوم.',
    case_update: 'أُضيف تحديث إلى قضية أو مراجعة تشارك فيها.', caseSubject: 'تحديث في قضية',
  },
} as const;

/** Signs the buyer in with the given notices and keeps every request that would change something. */
async function serve(page: Page, items: typeof NOTICES) {
  const writes: string[] = [];
  await page.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url()), key = `${request.method()} ${url.pathname}`;
    if (request.method() !== 'GET' && url.pathname !== `${api}/identity/v1/accounts/refresh`) writes.push(key);
    const body: unknown = key === `POST ${api}/identity/v1/accounts/refresh` ? session
      : key === `GET ${inbox}` ? { items, unread_count: items.length, total_count: items.length, next_cursor: null }
      : key === `GET ${inbox}/preferences` ? { optional_enabled: true, revision: 1 }
      : key === `GET ${inbox}/${NOTICES[0].id}/destination` ? { url: `/buying?reservation_id=${RESERVATION}` }
      : null;
    await route.fulfill({
      status: body ? 200 : 503, contentType: 'application/json',
      body: JSON.stringify(body ?? { error: { code: 'unavailable', request_id: 'email-notices' } }),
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
  const words = locale === 'ar' ? ar : en, mail = emailCopy[locale];
  const tag = `${viewport.width}-${locale}-${theme}`;

  test(`reads each notice as an unsent email in both languages and opens its record in ${locale} ${theme}`, async ({ page, context, baseURL }, testInfo) => {
    await chooseTheme(context, baseURL!, theme);
    const writes = await serve(page, NOTICES);
    await page.goto(`/${locale}/inbox`);
    const main = page.getByRole('main');
    await main.getByRole('link', { name: mail.link, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/${locale}/inbox/email$`));
    await expect(main.getByRole('heading', { level: 1, name: mail.title, exact: true })).toBeVisible();

    const records = main.locator('article');
    await expect(records).toHaveCount(NOTICES.length);
    await expect(main.getByText(SENT[locale].notSent, { exact: true })).toHaveCount(NOTICES.length);
    for (const [index, kind] of KINDS.entries()) {
      for (const [language, subjects] of [['en', en], ['ar', ar]] as const) {
        const email = records.nth(index).locator(`section[lang="${language}"]`);
        await expect(email).toHaveAttribute('dir', language === 'ar' ? 'rtl' : 'ltr');
        const subject = kind === 'case_update' ? SENT[language].caseSubject : subjects[kind];
        await expect(email.getByText(`${emailCopy[language].subject}: ${subject}`, { exact: true })).toBeVisible();
        await expect(email.getByText(SENT[language][kind], { exact: true })).toBeVisible();
        await expect(email.getByText(SENT[language].closing, { exact: true })).toBeVisible();
      }
    }
    await expect(records.filter({ hasText: words.sampleNotice })).toHaveCount(1);
    await expect(records.nth(KINDS.indexOf('quote_ready')).getByText(words.sampleNotice, { exact: true })).toBeVisible();
    await picture(page, testInfo, `email-notices-${tag}`);

    await records.first().getByRole('button', { name: words.payNow, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/${locale}/checkout/${RESERVATION}$`));
    expect(writes, 'reading and opening an email changes nothing').toEqual([]);
  });

  test(`says there is no email notice for an empty inbox in ${locale} ${theme}`, async ({ page, context, baseURL }, testInfo) => {
    await chooseTheme(context, baseURL!, theme);
    await serve(page, []);
    await page.goto(`/${locale}/inbox/email`);
    const main = page.getByRole('main');
    await expect(main.getByText(mail.empty, { exact: true })).toBeVisible();
    await expect(main.getByRole('link', { name: mail.back, exact: true })).toBeVisible();
    await picture(page, testInfo, `email-notices-empty-${tag}`);
  });
});
