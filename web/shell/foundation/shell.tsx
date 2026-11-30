'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { Menu, Watch } from 'lucide-react';
import { DirectionProvider, Sheet, SheetContent, SheetTrigger, Toaster } from '@beirut-time/ui/foundation';
import type { Locale } from '@/lib/i18n';
import type { NavEntry } from '@/registry-types';
import { PageReadProvider } from '@/lib/page-speed/provider';
import { PageWarmingLoader } from '@/lib/page-speed/loader';
import { mountHistoryScroll } from '@/lib/page-speed/history-scroll';
import { ShellNavigation } from './navigation';
import { ShellUpdates } from './updates';
import { LocaleControl } from './locale-control';
import { ShellProfile } from './profile';
import { SHELL_COPY } from './copy';
import { pageOwnsToasts, shellPath } from './path';
import { fitVisualViewport } from './viewport';
import { FoundationRouteFocus } from './route-focus';

const PHONE = '(max-width: 850px)';
const subscribeOnline = (run: () => void) => {
  window.addEventListener('online', run);window.addEventListener('offline', run);
  return () => {window.removeEventListener('online', run);window.removeEventListener('offline', run);};
};
const isOnline = () => navigator.onLine !== false;
const subscribePhone = (run: () => void) => {
  const media = window.matchMedia(PHONE);media.addEventListener('change', run);
  return () => media.removeEventListener('change', run);
};
const isPhone = () => window.matchMedia(PHONE).matches;
const DockSpace = () => <div className="bt-shell-quick-space" aria-hidden="true"/>;
const DockUnavailable = () => <div className="bt-shell-quick-space" data-bt-quick="unavailable" aria-hidden="true"/>;
const QuickNavigation = dynamic(() => import('./quick-navigation').then(view => view.QuickNavigation, () => DockUnavailable), {ssr: false, loading: DockSpace});

function BrandLink({locale}: {locale: Locale}) {
  return <Link href={`/${locale}`} prefetch={false} className="bt-shell-brand bt-pressable"><Watch aria-hidden="true"/><span>{SHELL_COPY[locale].brand}</span></Link>;
}

export function FoundationShell({locale, entries, path, children, accessRevision = 0}: {locale: Locale; entries: NavEntry[]; path: string; children: ReactNode; accessRevision?: number}) {
  const t = SHELL_COPY[locale], dir = locale === 'ar' ? 'rtl' : 'ltr';
  const content = useRef<HTMLElement>(null), topbar = useRef<HTMLElement>(null), opener = useRef<HTMLButtonElement | null>(null);
  const [drawer, setDrawer] = useState<string | null>(null), navigating = useRef(false);
  const history = useRef<ReturnType<typeof mountHistoryScroll> | null>(null), committed = useRef(path);
  const online = useSyncExternalStore(subscribeOnline, isOnline, () => true), phone = useSyncExternalStore(subscribePhone, isPhone, () => false);
  const open = phone && drawer === path;
  const attachFrame = useCallback((node: HTMLDivElement | null) => {if (node) return fitVisualViewport(node);}, []);
  useEffect(() => {
    // Attach after router hydration so stamping keeps its history integration.
    const frame = requestAnimationFrame(() => {
      if (!content.current) return;
      history.current = mountHistoryScroll(content.current);
      history.current.commit(committed.current);
    });
    return () => {cancelAnimationFrame(frame);history.current?.stop();history.current = null;};
  }, []);
  useEffect(() => {committed.current = path;history.current?.commit(path);}, [path]);
  useEffect(() => {
    if (drawer == null || drawer === path) return;
    const frame = requestAnimationFrame(() => setDrawer(current => current === drawer ? null : current));
    return () => cancelAnimationFrame(frame);
  }, [drawer, path]);
  useEffect(() => {
    const media = window.matchMedia(PHONE);
    const resize = () => {
      if (media.matches || drawer == null) return;
      navigating.current = true;
      setDrawer(null);
      content.current?.focus({preventScroll: true});
    };
    media.addEventListener('change', resize);
    return () => media.removeEventListener('change', resize);
  }, [drawer]);
  const openFromDock = (event: MouseEvent<HTMLButtonElement>) => {
    opener.current = event.currentTarget;navigating.current = false;setDrawer(path);
  };
  const onDrawerLink = (event: MouseEvent<HTMLDivElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
    if (!anchor || anchor.getAttribute('aria-disabled') === 'true' || anchor.hasAttribute('download')
      || anchor.origin !== window.location.origin || anchor.target && anchor.target !== '_self') return;
    // Bubble after the link has handed off to the router; never unmount it in capture.
    navigating.current = path !== shellPath(anchor.pathname);
    setDrawer(null);
  };

  return <DirectionProvider dir={dir}><div ref={attachFrame} className="bt-shell" dir={dir} lang={locale}>
    <a href="#main-content" className="bt-shell-skip">{t.skip}</a>
    {!phone && <aside className="bt-shell-rail"><BrandLink locale={locale}/><ShellNavigation entries={entries} locale={locale} path={path}/><ShellProfile locale={locale} path={path}/></aside>}
    <header ref={topbar} className="bt-shell-topbar">
      <Sheet open={open} onOpenChange={value => {
        if (value) {opener.current = topbar.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]') ?? null;navigating.current = false;}
        setDrawer(value ? path : null);
      }}>
        <SheetTrigger label={t.menu}><Menu aria-hidden="true"/></SheetTrigger>
        <SheetContent form="end" title={t.navigation} closeLabel={t.close} className="bt-navigation-sheet" onCloseAutoFocus={event => {
          if (navigating.current || drawer != null && drawer !== path) {event.preventDefault();return;}
          if (opener.current?.isConnected) {event.preventDefault();opener.current.focus({preventScroll: true});}
        }}>
          {phone && <div className="bt-shell-drawer-content" onClick={onDrawerLink}><BrandLink locale={locale}/>
            <ShellNavigation entries={entries} locale={locale} path={path}/><ShellProfile locale={locale} path={path}/></div>}
        </SheetContent>
      </Sheet><BrandLink locale={locale}/><LocaleControl locale={locale}/>
    </header>
    <main ref={content} id="main-content" className="pg-tray bt-shell-content" tabIndex={-1}>
      {!online && <p role="status" className="bt-shell-connectivity">{t.offline}</p>}
      <ShellUpdates locale={locale}/>
      <PageReadProvider key={accessRevision}>{children}<PageWarmingLoader/></PageReadProvider>
    </main>
    <FoundationRouteFocus main={content}/>
    {phone ? <QuickNavigation entries={entries} locale={locale} path={path} open={open} openMenu={openFromDock}/> : <DockSpace/>}
  </div>{!pageOwnsToasts(path) && <Toaster label={t.toasts} dismissLabel={t.dismiss} contentRef={content}/>}</DirectionProvider>;
}
