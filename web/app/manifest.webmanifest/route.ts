import { getLocale } from '@/shell/locale';
import { direction } from '@/lib/i18n';
import { SITE_COPY } from '@/lib/site';
import { THEME_PAGE_COLOR } from '@/lib/theme';
export async function GET() {
  const locale = await getLocale(), site = SITE_COPY[locale];
  // Installed, the site opens in its own window; a second launch reuses that window rather than opening another.
  return Response.json({ id: '/', name: site.name, short_name: site.name, description: site.description, start_url: `/${locale}`, scope: '/', lang: locale, dir: direction(locale), display: 'standalone', display_override: ['standalone', 'minimal-ui'], launch_handler: { client_mode: ['navigate-existing', 'auto'] }, orientation: 'any', background_color: THEME_PAGE_COLOR.light, theme_color: THEME_PAGE_COLOR.light, categories: ['shopping'],
    icons: [{ src: '/icons/bt-mark-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icons/bt-512.png', sizes: '512x512', type: 'image/png' }, { src: '/icons/bt-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }] }, { headers: { 'Content-Type': 'application/manifest+json' } });
}
