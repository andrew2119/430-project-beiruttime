import type { Metadata, Viewport } from 'next';
import { cookies } from 'next/headers';
import localFont from 'next/font/local';
import { parseTheme, THEME_COOKIE, THEME_PAGE_COLOR, type Theme } from '@/lib/theme';
import { ThemeProvider } from '@/shell/theme-provider';
import { direction, type Locale } from '@/lib/i18n';
import { getLocale, getPublicPath } from '@/shell/locale';
import { FoundationProviders } from '@/shell/foundation/providers';
import { ShellBoundary } from '@/shell/shell-boundary';
import { navigation } from '@/registry-loader';
import './globals.css';
const lexendDeca = localFont({ src: './fonts/lexend-deca.ttf', variable: '--font-lexend-deca', weight: '100 900', display: 'swap', adjustFontFallback: false, fallback: [] });
const arabic = localFont({ src: './fonts/noto-sans-arabic.ttf', variable: '--font-arabic', weight: '100 900', display: 'swap', preload: false });
// A tab names the page the person is on: the destination's own label, or the
// label of the destination it sits under, so a watch's page reads Watches.
// Pages that set their own title keep it; the front door reads Beirut Time.
const BRAND = { en: 'Beirut Time', ar: 'بيروت تايم' } as const;
const UNLISTED: { href: string; label: Record<Locale, string> }[] = [
  { href: '/help', label: { en: 'Help', ar: 'المساعدة' } },
  { href: '/business/membership', label: { en: 'Colleagues', ar: 'الزملاء' } },
];
const NAMED = [...navigation, ...UNLISTED].filter(entry => entry.href && entry.href !== '/');
function pageName(path: string, locale: Locale): string | null {
  const here = path.replace(/^\/(?:en|ar)(?=\/|$)/, '') || '/';
  return NAMED.filter(entry => here === entry.href || here.startsWith(`${entry.href}/`)).sort((a, b) => b.href.length - a.href.length)[0]?.label[locale] ?? null;
}
export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale(), name = pageName(await getPublicPath(), locale);
  return { title: { default: name ? `${name} · ${BRAND[locale]}` : BRAND[locale], template: `%s · ${BRAND[locale]}` }, description: locale==='ar'?'سوق الساعات المستقل في لبنان.':'Lebanon’s independent watch marketplace.', applicationName: 'Beirut Time', appleWebApp: { capable: true, statusBarStyle: 'default', title: 'Beirut Time' }, formatDetection: { telephone: false } };
}
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover' };
// The install manifest, the icons and the browser bar colour live in the root
// layout's own head. The per-page metadata block is replaced on every page change
// inside the site, and a browser fetches the manifest and icons again for each new
// link, so these stay out of it. The page follows the saved theme only, so the bar
// carries one colour, the canvas of the theme this response renders; the theme
// provider repaints it on change.
function SiteHead({ locale, theme }: { locale: string; theme: Theme }) {
  return <head><meta name="theme-color" content={THEME_PAGE_COLOR[theme]}/><link rel="manifest" href={`/${locale}/manifest.webmanifest`}/><link rel="icon" href="/icons/bt-192.png"/><link rel="apple-touch-icon" href="/icons/bt-192.png"/></head>;
}
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const locale = await getLocale();
  const theme = parseTheme((await cookies()).get(THEME_COOKIE)?.value);
  const path = await getPublicPath();
  return <html lang={locale} dir={direction(locale)} data-theme={theme} className={[lexendDeca.variable, arabic.variable].join(' ')}><SiteHead locale={locale} theme={theme}/><body><ThemeProvider initialTheme={theme}><FoundationProviders locale={locale}><ShellBoundary serverPath={path} locale={locale} entries={navigation}>{children}</ShellBoundary></FoundationProviders></ThemeProvider></body></html>;
}
