'use client';

import { useEffect, useState, type ComponentType } from 'react';
import type { Locale } from '@/lib/i18n';

/** The note the demo's sample-tab page leaves in one tab's own storage. */
const SAMPLE_TAB = /^(demo|click-test):(buyer|seller|staff|operator|rival)$/;
function sampleTab() {
  try { return SAMPLE_TAB.test(sessionStorage.getItem('bt-sample-tab') ?? ''); } catch { return false; }
}

/** Live deal pop-ups belong to the demo's sample tabs. Every other tab, which includes every
 * tab on the live site, gains no request and loads no further code. */
export function LiveDealsGate({ locale, path }: { locale: Locale; path: string }) {
  const [Watcher, setWatcher] = useState<ComponentType<{ locale: Locale }> | null>(null);
  useEffect(() => {
    let current = true;
    const look = () => {
      if (sampleTab()) void import('./watcher').then(module => { if (current) setWatcher(() => module.LiveDeals); }, () => {});
    };
    look();
    window.addEventListener('bt:access-change', look);
    return () => { current = false; window.removeEventListener('bt:access-change', look); };
  }, [path]);
  return Watcher ? <Watcher locale={locale}/> : null;
}
