import { test, expect, type BrowserContext, type Page } from '@playwright/test';

/**
 * FE-04: the navigation follows who the person is. Everyone signed in starts
 * with My buying (Inbox, My buying, Reservations). Selling appears once a person
 * may sell, with one 'Apply to sell privately' entry before that. Business
 * members get My business and keep their own entries under Personal. Guests see
 * the marketplace with Help. Brand-only pages refusing other people wait on the
 * brand refusal page.
 */

/** Every row is read in both languages, both themes, on a desk and on a phone. */
const ROWS = (['en', 'ar'] as const).flatMap(locale => (['light', 'dark'] as const).flatMap(theme =>
  ([[1440, 900], [390, 844]] as const).map(([width, height]) => ({ locale, theme, width, height, phone: width < 800 }))));
type Row = (typeof ROWS)[number];
const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
const API = '/api/web/v1';
const NAME = 'Sample Reader';
type Grant = { organization_id: string; roles: string[]; permissions: string[] };
function sessionFor(roles: string[], grants: Grant[] = []) {
  return { access_token: 'sample-token', token_type: 'Bearer', expires_in: 900,
    account: { id: 'account-1', email: 'reader@example.test', display_name: NAME },
    principal: { actor: { subject_id: 'account-1', session_id: 'session-1', organization_id: null }, roles, permissions: [],
      organizations: grants.map(grant => grant.organization_id), organization_grants: grants },
    access_fingerprint: 'fingerprint-1' };
}
/** A signed-in reader, answered at the session's own refresh. */
async function signIn(page: Page, roles: string[], grants: Grant[] = []) {
  await page.route(url => url.pathname === `${API}/identity/v1/accounts/refresh`, route => route.fulfill(json(sessionFor(roles, grants))));
}
async function open(page: Page, context: BrowserContext, baseURL: string | undefined, row: Row, path: string) {
  await context.addCookies([{ name: 'bt-theme', value: row.theme, url: baseURL!, sameSite: 'Lax' }]);
  await page.setViewportSize({ width: row.width, height: row.height });
  await page.goto(`/${row.locale}${path}`);
}
/** The navigation the reader sees: the rail on a desk, the opened menu on a phone. */
async function navigation(page: Page, row: Row) {
  if (!row.phone) return page.locator('.bt-shell-rail');
  await page.locator('.bt-shell-dock-menu').click();
  const drawer = page.getByRole('dialog');
  await expect(drawer).toBeVisible();
  return drawer;
}

const COPY = {
  en: { buying: ['Inbox', 'My buying', 'Reservations'], apply: 'Apply to sell privately', help: 'Help' },
  ar: { buying: ['الصندوق', 'مشترياتي', 'الحجوزات'], apply: 'قدّم طلبًا للبيع الفردي', help: 'المساعدة' },
} as const;
const groupsOf = async (nav: Awaited<ReturnType<typeof navigation>>) => nav.locator('[data-group]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-group')));

for (const row of ROWS) {
  const t = COPY[row.locale], label = `${row.locale} ${row.theme} ${row.width}x${row.height}`;
  test(`a guest sees the marketplace with Help and no private groups (${label})`, async ({ page, context, baseURL }) => {
    await open(page, context, baseURL, row, '/watches');
    const nav = await navigation(page, row);
    await expect(nav.locator('[data-group="market"]').getByRole('link', { name: t.help, exact: true })).toBeVisible();
    expect(await groupsOf(nav)).toEqual(['market']);
  });

  test(`a buyer starts with My buying and one way to apply to sell (${label})`, async ({ page, context, baseURL }) => {
    await signIn(page, ['buyer']);
    await open(page, context, baseURL, row, '/watches');
    const nav = await navigation(page, row);
    await expect(nav.locator('[data-group="buying"]').getByRole('link').first()).toHaveText(t.buying[0]);
    const groups = await groupsOf(nav);
    expect(groups[0]).toBe('buying');
    expect(groups).not.toContain('selling');
    expect(groups).not.toContain('business');
    const buying = await nav.locator('[data-group="buying"]').getByRole('link').allTextContents();
    expect(buying.slice(0, 3)).toEqual([...t.buying]);
    await expect(nav.getByRole('link', { name: t.apply, exact: true })).toHaveCount(1);
  });

  test(`an approved private seller gets Selling and no apply entry (${label})`, async ({ page, context, baseURL }) => {
    await signIn(page, ['buyer', 'private_seller']);
    await open(page, context, baseURL, row, '/watches');
    const nav = await navigation(page, row);
    await expect(nav.locator('[data-group="selling"]')).toBeVisible();
    await expect(nav.getByRole('link', { name: t.apply, exact: true })).toHaveCount(0);
  });

  test(`a business member gets My business and Personal after My buying (${label})`, async ({ page, context, baseURL }) => {
    await signIn(page, ['buyer', 'dealer'], [{ organization_id: 'business-1', roles: ['dealer'], permissions: [] }]);
    await open(page, context, baseURL, row, '/watches');
    const nav = await navigation(page, row);
    await expect(nav.locator('[data-group="business"]')).toBeVisible();
    const groups = await groupsOf(nav);
    expect(groups.indexOf('buying')).toBe(0);
    expect(groups.indexOf('business')).toBeGreaterThan(0);
    expect(groups.indexOf('personal')).toBeGreaterThan(groups.indexOf('business'));
    expect(groups.at(-1)).toBe('market');
  });
}
