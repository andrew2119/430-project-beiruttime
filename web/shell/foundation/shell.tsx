'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Menu } from 'lucide-react';
import { Button, DirectionProvider, ScrollRegion, Sheet, SheetCloseX, SheetHeader, SheetHeading, SheetContent, SheetTitle, SheetTrigger, Toaster } from '@beirut-time/ui/foundation';
import type { Locale } from '@/lib/i18n';
import type { NavEntry } from '@/registry-types';
import { PageReadProvider } from '@/lib/page-speed/provider';
import { PageWarmingLoader } from '@/lib/page-speed/loader';
import { Brand, brandClickHeld } from '@/shell/brand';
import { ShellDock, ShellNavigation } from './navigation';
import { ShellUpdates } from './updates';
import { ConnectivityBanner } from './connectivity';
import { ShellProfile, ShellTopbarAccount } from './profile';
import { SHELL_COPY } from './copy';
import { DemoSiteNotice } from '../demo-notice';
import { LiveDealsGate } from '@/features/live-deals/gate';
import { pageOwnsToasts } from './path';
import { fitVisualViewport, watchKeyboard } from './viewport';
const subscribePhone = (run:()=>void)=>{const media = window.matchMedia('(max-width: 850px)');(globalThis as unknown as {__btDiag?:unknown[]}).__btDiag?.push({k:'phone-sub',t:performance.now(),inner:innerWidth,m:media.matches});media.addEventListener('change',()=>{(globalThis as unknown as {__btDiag?:unknown[]}).__btDiag?.push({k:'phone-change',t:performance.now(),inner:innerWidth,m:media.matches});});media.addEventListener('change',run);return()=>media.removeEventListener('change',run);};
const isPhone = ()=>window.matchMedia('(max-width: 850px)').matches;
/** A new page announces itself by its main heading. Focus lands on the first h1
 * in the content frame, made focusable with tabindex -1, without scrolling; until
 * the page streams one in, the frame holds focus and hands it on only if nothing
 * else took it meanwhile. A link to a section of the new page opens at that section
 * and focuses its heading, or the page's main heading when the section has none. A
 * section that loads later is opened then, unless the reader has pressed a key,
 * clicked, touched, scrolled or moved focus meanwhile. That act is recorded on
 * the document as data-reader-moved until the next arrival, so a section that
 * places itself leaves the reader where they are too. */
export function focusRouteHeading(main:HTMLElement|null, view:Window = window): ()=>void {
  if (!main) return ()=>{};
  let observer:MutationObserver|undefined, held:HTMLElement|undefined;
  const events = ['keydown','pointerdown','click','touchstart','wheel','focusin','scroll'] as const;
  let placing = false;
  /** The frame's own focus move, so it is not read as the reader's. */
  const place = (target:HTMLElement)=>{placing = true;target.focus({preventScroll:true});placing = false;};
  /** The frame holds the top and places focus on itself or a heading; any other act is the reader's.
   * Focus arriving from nowhere on what the frame holds is the window coming back. */
  const act = (event:Event)=>{
    if (event.type === 'focusin' && (placing || !(event as FocusEvent).relatedTarget && (event.target === main || event.target === held))) return;
    if (event.type === 'scroll' && event.target === main && main.scrollTop === 0) return;
    root.setAttribute('data-reader-moved','');
    stop();
  };
  const root = main.ownerDocument.documentElement;
  root.removeAttribute('data-reader-moved');
  /** Whether any of a section is on screen: moving to it then takes nobody anywhere. */
  const inView = (section:HTMLElement)=>{const box = section.getBoundingClientRect(), frame = main.getBoundingClientRect();return box.bottom > frame.top && box.top < frame.bottom;};
  /** Ends the wait for content that has not loaded yet. */
  const stop = ()=>{
    observer?.disconnect();
    for (const event of events) main.ownerDocument.removeEventListener(event,act,true);
  };
  const settle = (heading:HTMLElement)=>{
    if (!heading.hasAttribute('tabindex')) heading.tabIndex = -1;
    place(heading);
  };
  const frame = view.requestAnimationFrame(()=>{
    main.scrollTo({top:0,behavior:'instant'});
    const named = view.location.hash.slice(1);
    /** True once nothing is left to wait for. A late arrival never takes focus the reader moved. */
    const arrive = (late:boolean)=>{
      const active = main.ownerDocument.activeElement;
      const free = !late || active === held || active === main || active === main.ownerDocument.body;
      const section = named ? main.ownerDocument.getElementById(named) : null;
      if (section && main.contains(section)) {
        // The router scrolls to a late section itself, just before it is seen here; a page
        // scrolled anywhere else was scrolled by the reader.
        if (free && (!late || main.scrollTop === 0 || inView(section))) {
          section.scrollIntoView({block:'start',behavior:'instant'});
          const own = section.matches('h1,h2,h3,h4,h5,h6') ? section : section.querySelector<HTMLElement>('h1,h2,h3,h4,h5,h6');
          settle(own ?? main.querySelector<HTMLElement>('h1') ?? main);
        } else {
          // The move can be seen here before its own event arrives, so the mark is set now.
          root.setAttribute('data-reader-moved','');
        }
        return true;
      }
      const heading = main.querySelector<HTMLElement>('h1');
      if (!heading) return false;
      if (heading !== held && free) {held = heading;settle(heading);}
      return !named;
    };
    if (arrive(false)) return;
    if (!held) place(main);
    // While the address names another fragment (history reports no page event) nothing is placed;
    // coming Back to this one finds it still wanted.
    observer = new MutationObserver(()=>{if (named && view.location.hash.slice(1) !== named) return;if (arrive(true)) stop();});
    observer.observe(main,{childList:true,subtree:true});
    // A reader who acts while a section is still loading has chosen their own place.
    if (named) for (const event of events) main.ownerDocument.addEventListener(event,act,{capture:true,passive:true});
  });
  return ()=>{view.cancelAnimationFrame(frame);stop();};
}
/** The brand mark reads the person's landing, so each mark carries the same
 * read scope as the page: one scope per access, shared by every provider that
 * asks for it, so the one applicant read serves the mark and the page alike.
 * Only the mark sits inside it, so when access changes the rail, the header and
 * the drawer keep their place, focus and scroll, and only the mark is redrawn. */
function ScopedBrand({locale,accessRevision}: {locale:Locale;accessRevision:number}) {return <PageReadProvider key={accessRevision}><Brand locale={locale} label={SHELL_COPY[locale].brand}/></PageReadProvider>;}
/** Same frame exists in server HTML, while identity and route answers restore.
 * There is no auth animation or duplicate boot shell to hand off at hydration. */
export function FoundationShell({locale,entries,path,children,accessRevision=0}: {locale:Locale;entries:NavEntry[];path:string;children:ReactNode;accessRevision?:number}) {
  const t = SHELL_COPY[locale], content = useRef<HTMLElement|null>(null), previous = useRef(path);
  const [drawer,setDrawer] = useState<string|null>(null), navigating = useRef(false);
  const topbar = useRef<HTMLElement|null>(null), menuTrigger = useRef<HTMLButtonElement|null>(null), escaped = useRef(false);
  const phone = useSyncExternalStore(subscribePhone,isPhone,()=>false);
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
    const resize = ()=>{(globalThis as unknown as {__btDiag?:unknown[]}).__btDiag?.push({k:'widen',t:performance.now(),inner:innerWidth,m:media.matches,drawer,path});if (media.matches && drawer === path) {navigating.current = true;setDrawer(null);content.current?.focus({preventScroll:true});}};
    (globalThis as unknown as {__btDiag?:unknown[]}).__btDiag?.push({k:'widen-sub',t:performance.now(),drawer,path,m:media.matches});media.addEventListener('change',resize);return()=>media.removeEventListener('change',resize);
  },[drawer,path]);
  return <DirectionProvider dir={locale === 'ar' ? 'rtl' : 'ltr'}><div ref={attachFrame} className="bt-shell" dir={locale === 'ar' ? 'rtl' : 'ltr'} lang={locale}>
    <a href="#main-content" className="bt-shell-skip">{t.skip}</a>
    {!phone && <aside className="bt-shell-rail"><ScopedBrand locale={locale} accessRevision={accessRevision}/><ShellNavigation entries={entries} locale={locale} path={path}/><ShellProfile locale={locale} path={path}/></aside>}
    <header ref={topbar} className="bt-shell-topbar"><Sheet open={open} onOpenChange={value=>{if (value) {menuTrigger.current = topbar.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]') ?? null;escaped.current = false;}navigating.current = false;setDrawer(value ? path : null);}}><SheetTrigger asChild><Button raised variant="outline" size="icon" aria-label={t.menu}><Menu aria-hidden="true"/></Button></SheetTrigger>
      <SheetContent form="start" className="bt-navigation-sheet" onEscapeKeyDown={()=>{escaped.current = true;}} onCloseAutoFocus={event=>{if (navigating.current || drawer != null && drawer !== path) {event.preventDefault();return;}if ((escaped.current || menuTrigger.current?.closest('.bt-shell-dock')) && menuTrigger.current?.isConnected) {event.preventDefault();menuTrigger.current.focus({preventScroll:true});}escaped.current = false;}}>
        <SheetHeader><SheetHeading><SheetTitle>{t.navigation}</SheetTitle></SheetHeading><SheetCloseX label={t.close}/></SheetHeader>
        <ScrollRegion label={t.navigation} className="bt-surface-body">
        {/* Close in the bubble phase, after the link's own handler has started the in-app navigation: closing earlier unmounts the link first, and the browser then does a full page load. A click on the brand mark that is still waiting for the person's landing starts no navigation yet, so that close alone hands focus back as any other does; every other link is a page change, even while that wait lasts. */}
        {phone && <div className="bt-shell-drawer-content" role="presentation" onClick={event=>{const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;if (anchor && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0) {navigating.current = !(anchor.classList.contains('bt-shell-brand') && brandClickHeld());setDrawer(null);}}}><ScopedBrand locale={locale} accessRevision={accessRevision}/><ShellNavigation entries={entries} locale={locale} path={path}/><ShellProfile locale={locale} path={path}/></div>}
        </ScrollRegion>
      </SheetContent></Sheet><ScopedBrand locale={locale} accessRevision={accessRevision}/><ShellTopbarAccount locale={locale} path={path}/></header>
    <PageReadProvider key={accessRevision}><main ref={content} id="main-content" className="pg-tray bt-shell-content" tabIndex={-1}><ConnectivityBanner locale={locale}/><ShellUpdates locale={locale}/>{children}<DemoSiteNotice locale={locale}/></main><PageWarmingLoader/></PageReadProvider>
    <ShellDock entries={entries} locale={locale} path={path} open={open} onMenu={openFrom}/>
  </div>{!pageOwnsToasts(path) && <Toaster label={t.toasts} dismissLabel={t.dismiss} contentRef={content}/>}<LiveDealsGate locale={locale} path={path}/></DirectionProvider>;
}
