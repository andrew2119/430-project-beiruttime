'use client';

import './globals.css';
import { useSyncExternalStore } from 'react';
import { Button } from '@beirut-time/ui/foundation';
import { RecoveryFace } from '@/shell/foundation/page';
import { direction, messages } from '@/lib/i18n';
import { pageThemeColor } from '@/lib/brand';
import { parseTheme, THEME_COOKIE } from '@/lib/theme';

const subscribe = () => () => {};
function documentPreference() {
  let cookies = '';
  try {cookies = document.cookie;} catch { /* Recovery does not depend on storage. */ }
  const cookie = (name: string) => cookies.split(';').map(value => value.trim()).find(value => value.startsWith(`${name}=`))?.slice(name.length + 1);
  const prefix = window.location.pathname.split('/')[1];
  const locale = prefix === 'ar' || prefix === 'en' ? prefix : cookie('bt-locale') === 'ar' ? 'ar' : 'en';
  return `${locale}:${parseTheme(cookie(THEME_COOKIE))}`;
}

/** The root error boundary receives no request preferences. Keep both recovery
 * languages available before the browser can read its address and cookie. */
export default function GlobalError({error, reset}: {error: Error & {digest?: string}; reset: () => void}) {
  const preference = useSyncExternalStore(subscribe, documentPreference, () => '');
  const locale = preference.startsWith('ar:') ? 'ar' : 'en', t = messages(locale);
  const theme = preference ? parseTheme(preference.split(':')[1]) : undefined;
  return <html lang={locale} dir={direction(locale)} data-theme={theme} className={preference ? undefined : 'bt-recovery-unset'}>
    <head><title>{preference ? t.errorTitle : `${t.errorTitle} · ${messages('ar').errorTitle}`}</title>
      <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/>
      {theme ? <meta name="theme-color" content={pageThemeColor(theme)}/> : <>
        <meta name="theme-color" media="(prefers-color-scheme: light)" content={pageThemeColor('light')}/>
        <meta name="theme-color" media="(prefers-color-scheme: dark)" content={pageThemeColor('dark')}/>
      </>}</head>
    <body><main className="bt-recovery-document" id="main-content">
      <RecoveryFace kind="error" title={t.errorTitle} body={locale === 'ar' ? 'تعذّر فتح بيروت تايم.' : 'Beirut Time could not open.'}>
        {!preference && <p lang="ar" dir="rtl" className="bt-recovery-detail">تعذّر فتح بيروت تايم. حاول من جديد.</p>}
        {error.digest && <p className="bt-recovery-detail">{locale === 'ar' ? 'المرجع: ' : 'Reference: '}<bdi>{error.digest}</bdi></p>}
        <Button variant="outline" onClick={reset}>{t.retry}{!preference && <> · <span lang="ar" dir="rtl">{messages('ar').retry}</span></>}</Button>
      </RecoveryFace>
    </main></body>
  </html>;
}
