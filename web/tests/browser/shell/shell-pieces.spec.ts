import { test, expect } from '@playwright/test';

/**
 * The shell pieces every page shares: each page names itself in the browser tab,
 * the old Dashboard address opens the person's own start, a missing address stays
 * in the page frame, and losing the connection pins a card that can recheck.
 */

const ID = '00000000-0000-4000-8000-000000000000';
/** Each page and the name its tab carries, read from the server's own answer. */
const TITLES: [string, string, string][] = [
  ['/seller/auctions', 'Auctions', 'المزادات'],
  ['/auction-policy', 'Auction policy', 'سياسة المزاد'],
  ['/brand-quotes', 'Brand quotes', 'عروض العلامة'],
  ['/custom-requests', 'Private requests', 'الطلبات الخاصة'],
  [`/watches/${ID}`, 'Watch details', 'تفاصيل الساعة'],
  ['/watches', 'Watches', 'الساعات'],
  ['/business/contacts', 'Verified contacts', 'بيانات اتصال موثّقة'],
  ['/business/membership', 'Authorized colleagues', 'الزملاء المخوّلون'],
  ['/business/review-history', 'Verification requests', 'طلبات التحقق'],
  [`/checkout/${ID}`, 'Reservation details', 'تفاصيل الحجز'],
  ['/checkout', 'Reservations', 'الحجوزات'],
  [`/buyer/auctions/${ID}`, 'Auction bidding', 'المزايدة في المزاد'],
  ['/buyer', 'My buying', 'مشترياتي'],
  ['/buying', 'Buying readiness', 'جاهزية الشراء'],
  ['/cancellations', 'Cancel a reservation', 'إلغاء حجز'],
  ['/image-credits', 'Image credits', 'حقوق الصور'],
  ['/business-intake', 'Workshop intake', 'استلام الورشة'],
  [`/seller/listings/${ID}`, 'Edit listing', 'تعديل الإعلان'],
  ['/seller/listings', 'My listings', 'إعلاناتي'],
  ['/offers', 'Offers', 'العروض'],
  ['/seller/payout-recipient', 'Payout recipient', 'مستلم العائدات'],
  ['/prices', 'Exact prices', 'الأسعار الدقيقة'],
  ['/repair-quotes', 'Repair quotes', 'عروض الإصلاح'],
  ['/seller/dashboard', 'Seller workspace', 'لوحة البائع'],
  ['/services', 'Official care', 'العناية الرسمية'],
  ['/seller/withdrawals', 'Withdrawals', 'سحب الإعلانات'],
];
const SUFFIX = { en: ' · Beirut Time', ar: ' · بيروت تايم' } as const;

for (const locale of ['en', 'ar'] as const) {
  test(`every page names itself in the browser tab in ${locale}`, async ({ request }) => {
    for (const [path, en, ar] of TITLES) {
      const answer = await request.get(`/${locale}${path}`);
      expect(answer.status(), path).toBeLessThan(400);
      const title = /<title>([^<]*)<\/title>/.exec(await answer.text())?.[1];
      expect(title, path).toBe(`${locale === 'ar' ? ar : en}${SUFFIX[locale]}`);
    }
  });
}

test('the old Dashboard address opens the start page for the reader', async ({ page }) => {
  await page.goto('/en/dashboard');
  await expect(page).toHaveURL(/\/en\/watches$/);
  await expect(page.locator('main h1')).toBeVisible();
});

const MISSING = {
  en: { title: 'This page could not be found', home: 'Return home' },
  ar: { title: 'تعذر العثور على هذه الصفحة', home: 'العودة إلى الرئيسية' },
} as const;

for (const locale of ['en', 'ar'] as const) {
  test(`a missing address stays in the page frame with a way home in ${locale}`, async ({ page }) => {
    const t = MISSING[locale];
    const answer = await page.goto(`/${locale}/no-such-page-here`);
    expect(answer?.status()).toBe(404);
    const frame = page.locator('.bt-page .bt-page-body');
    await expect(frame.getByRole('heading', { level: 1, name: t.title })).toBeVisible();
    await expect(frame.getByRole('link', { name: t.home, exact: true })).toHaveAttribute('href', `/${locale}`);
  });
}

test('losing the connection pins a card that rechecks, and its return is announced', async ({ page, context }) => {
  await page.goto('/en/watches');
  await expect(page.locator('main h1')).toBeVisible();
  await context.setOffline(true);
  const card = page.getByRole('region', { name: 'You’re offline.' });
  await expect(card).toBeVisible();
  // The spoken line stays on the page and only its words change, so the first loss is announced.
  const spoken = page.getByRole('status').filter({ hasText: 'You’re offline.' });
  await expect(spoken).toContainText('Live information may be unavailable.');
  await expect(card).toContainText('Live information may be unavailable.');
  await card.getByRole('button', { name: 'Try again' }).click();
  await expect(spoken).toContainText('Still offline. Checked just now.');
  await expect(card).toContainText('Still offline. Checked just now.');
  await context.setOffline(false);
  await expect(card).toBeHidden();
  await expect(page.getByText('Back online.')).toBeVisible();
});
