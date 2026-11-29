import { afterEach, expect, test, vi } from 'vitest';
import { THEME_PAGE_COLOR } from '../lib/theme';

const locale = vi.hoisted(() => ({ current: 'en' as 'en' | 'ar' }));
vi.mock('@/shell/locale', () => ({ getLocale: async () => locale.current }));

afterEach(() => { locale.current = 'en'; });

async function manifest(current: 'en' | 'ar') {
  locale.current = current;
  const { GET } = await import('../app/manifest.webmanifest/route');
  const response = await GET();
  expect(response.headers.get('content-type')).toBe('application/manifest+json');
  return response.json();
}

// The wording is written out here, so a change to it has to be made on purpose.
const WORDING = {
  en: { name: 'Beirut Time', description: 'Lebanon’s independent watch marketplace.' },
  ar: { name: 'بيروت تايم', description: 'سوق الساعات المستقل في لبنان.' },
} as const;

for (const current of ['en', 'ar'] as const) {
  test(`the ${current} install manifest names and describes the site`, async () => {
    const body = await manifest(current);
    expect(body).toMatchObject({ name: WORDING[current].name, short_name: WORDING[current].name, description: WORDING[current].description, lang: current, dir: current === 'ar' ? 'rtl' : 'ltr', start_url: `/${current}` });
  });
}

test('the installed site opens in its own window, falls back to a slim bar, and reuses an open window', async () => {
  const body = await manifest('en');
  expect(body.display).toBe('standalone');
  expect(body.display_override).toEqual(['standalone', 'minimal-ui']);
  expect(body.launch_handler).toEqual({ client_mode: ['navigate-existing', 'auto'] });
});

test('the installed window is drawn in the light page colour', async () => {
  const body = await manifest('ar');
  expect(body.theme_color).toBe(THEME_PAGE_COLOR.light);
  expect(body.background_color).toBe(THEME_PAGE_COLOR.light);
});
