'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import Link from 'next/link';
import { Menu } from 'lucide-react';
import { DirectionProvider, Sheet, SheetContent, SheetTrigger, Toaster } from '@beirut-time/ui/foundation';
import type { Locale } from '@/lib/i18n';
import type { NavEntry } from '@/registry-types';
import { PageReadProvider } from '@/lib/page-speed/provider';
import { PageWarmingLoader } from '@/lib/page-speed/loader';
import { ShellDock, ShellNavigation } from './navigation';
import { ShellUpdates } from './updates';
import { ShellProfile } from './profile';
import { SHELL_COPY } from './copy';
import { DemoSiteNotice } from '../demo-notice';
import { LiveDealsGate } from '@/features/live-deals/gate';
import { pageOwnsToasts } from './path';
import { fitVisualViewport, watchKeyboard } from './viewport';
const subscribeOnline = (run:()=>void)=>{window.addEventListener('online',run);window.addEventListener('offline',run);return()=>{window.removeEventListener('online',run);window.removeEventListener('offline',run);};};
const isOnline = ()=>navigator.onLine !== false;
const subscribePhone = (run:()=>void)=>{const media = window.matchMedia('(max-width: 850px)');media.addEventListener('change',run);return()=>media.removeEventListener('change',run);};
const isPhone = ()=>window.matchMedia('(max-width: 850px)').matches;
/** A new page announces itself by its main heading. Focus lands on the first h1
 * in the content frame, made focusable with tabindex -1, without scrolling; until
 * the page streams one in, the frame holds focus and hands it on only if nothing
 * else took it meanwhile. */
export function focusRouteHeading(main:HTMLElement|null, view:Window = window): ()=>void {
  if (!main) return ()=>{};
  let observer:MutationObserver|undefined;
  const settle = (heading:HTMLElement)=>{
    if (!heading.hasAttribute('tabindex')) heading.tabIndex = -1;
    heading.focus({preventScroll:true});
  };
  const frame = view.requestAnimationFrame(()=>{
    main.scrollTo({top:0,behavior:'instant'});
    const heading = main.querySelector<HTMLElement>('h1');
    if (heading) {settle(heading);return;}
    main.focus({preventScroll:true});
    observer = new MutationObserver(()=>{
      const late = main.querySelector<HTMLElement>('h1');
      if (!late) return;
      observer?.disconnect();
      const active = main.ownerDocument.activeElement;
      if (active === main || active === main.ownerDocument.body) settle(late);
    });
    observer.observe(main,{childList:true,subtree:true});
  });
  return ()=>{view.cancelAnimationFrame(frame);observer?.disconnect();};
}
/** The watch mark: solid strap ends and crown, a heavy case and hands, so it holds at header size. The icon files in public/icons draw the same shapes. */
function BrandMark() {return <svg className="bt-brand-mark" viewBox="0 0 43 32" fill="currentColor" aria-hidden="true"><rect x="16" y="1" width="11" height="6.5" rx="1"/><rect x="16" y="24.5" width="11" height="6.5" rx="1"/><rect x="32" y="13" width="4" height="6" rx="1"/><g fill="none" stroke="currentColor"><circle cx="21.5" cy="16" r="10" strokeWidth="3"/><path d="M21.5 11v5l3.5 2" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"/></g></svg>;}
/** The mark is the way back to the marketplace's front: Watches. */
function BrandLink({locale}: {locale:Locale}) {return <Link href={`/${locale}/watches`} prefetch={true} className="bt-shell-brand bt-pressable"><BrandMark/><span>{SHELL_COPY[locale].brand}</span></Link>;}
/** Same frame exists in server HTML, while identity and route answers restore.
 * There is no auth animation or duplicate boot shell to hand off at hydration. */
export function FoundationShell({locale,entries,path,children,accessRevision=0}: {locale:Locale;entries:NavEntry[];path:string;children:ReactNode;accessRevision?:number}) {
  const t = SHELL_COPY[locale], content = useRef<HTMLElement|null>(null), previous = useRef(path);
  const [drawer,setDrawer] = useState<string|null>(null), navigating = useRef(false);
  const topbar = useRef<HTMLElement|null>(null), menuTrigger = useRef<HTMLButtonElement|null>(null), escaped = useRef(false);
  const online = useSyncExternalStore(subscribeOnline,isOnline,()=>true), phone = useSyncExternalStore(subscribePhone,isPhone,()=>false);
  const open = phone && drawer === path;
  const attachFrame = useCallback((node:HTMLDivElement|null)=>{if (!node) return;const fit = fitVisualViewport(node), keyboard = watchKeyboard();return ()=>{fit();keyboard();};},[]);
  const openFrom = useCallback((button:HTMLButtonElement)=>{menuTrigger.current = button;escaped.current = false;navigating.current = false;setDrawer(path);},[path]);
  useEffect(()=>{
    if (previous.current === path) return;
    previous.current = path;
    return focusRouteHeading(content.current);
  },[path]);
  useEffect(()=>{
    const media = window.matchMedia('(min-width: 851px)');
    const resize = ()=>{if (media.matches && drawer === path) {navigating.current = true;setDrawer(null);content.current?.focus({preventScroll:true});}};
    media.addEventListener('change',resize);return()=>media.removeEventListener('change',resize);
  },[drawer,path]);
  return <DirectionProvider dir={locale === 'ar' ? 'rtl' : 'ltr'}><div ref={attachFrame} className="bt-shell" dir={locale === 'ar' ? 'rtl' : 'ltr'} lang={locale}>
    <a href="#main-content" className="bt-shell-skip">{t.skip}</a>
    {!phone && <aside className="bt-shell-rail"><BrandLink locale={locale}/><ShellNavigation entries={entries} locale={locale} path={path}/><ShellProfile locale={locale} path={path}/></aside>}
    <header ref={topbar} className="bt-shell-topbar"><Sheet open={open} onOpenChange={value=>{if (value) {menuTrigger.current = topbar.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]') ?? null;escaped.current = false;}navigating.current = false;setDrawer(value ? path : null);}}><SheetTrigger label={t.menu}><Menu aria-hidden="true"/></SheetTrigger>
      <SheetContent form="end" title={t.navigation} closeLabel={t.close} className="bt-navigation-sheet" onEscapeKeyDown={()=>{escaped.current = true;}} onCloseAutoFocus={event=>{if (navigating.current || drawer != null && drawer !== path) {event.preventDefault();return;}if ((escaped.current || menuTrigger.current?.closest('.bt-shell-dock')) && menuTrigger.current?.isConnected) {event.preventDefault();menuTrigger.current.focus({preventScroll:true});}escaped.current = false;}}>
        {/* Close in the bubble phase, after the link's own handler has started the in-app navigation: closing earlier unmounts the link first, and the browser then does a full page load. */}
        {phone && <div className="bt-shell-drawer-content" role="presentation" onClick={event=>{const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;if (anchor && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0) {navigating.current = true;setDrawer(null);}}}><BrandLink locale={locale}/><ShellNavigation entries={entries} locale={locale} path={path}/><ShellProfile locale={locale} path={path}/></div>}
      </SheetContent></Sheet><BrandLink locale={locale}/></header>
    <PageReadProvider key={accessRevision}><main ref={content} id="main-content" className="pg-tray bt-shell-content" tabIndex={-1}>{!online && <p role="status" className="bt-shell-connectivity">{t.offline}</p>}<ShellUpdates locale={locale}/>{children}<DemoSiteNotice locale={locale}/></main><PageWarmingLoader/></PageReadProvider>
    <ShellDock entries={entries} locale={locale} path={path} open={open} onMenu={openFrom}/>
  </div>{!pageOwnsToasts(path) && <Toaster label={t.toasts} dismissLabel={t.dismiss} contentRef={content}/>}<LiveDealsGate locale={locale} path={path}/></DirectionProvider>;
}
