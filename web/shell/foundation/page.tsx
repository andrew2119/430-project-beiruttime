'use client';
/* The page header, the one card every page draws (web/shell/page-header.tsx adapts the
 * older call sites to it), the page frame around it and the loading frame that keeps
 * its geometry. Looks: web/styles/page-header.css, sticky.css and tabs.css. */
import { isValidElement, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { Search, type LucideIcon } from 'lucide-react';
import { QueryClientContext, type Query, type QueryCache } from '@tanstack/react-query';
import { Button, Input, RowSkeleton, Skeleton } from '@beirut-time/ui/foundation';
import { StickyHeader } from '../sticky-header';
import { TipBubble, useHeaderTips, useTitleFit } from '../header-tips';
import { useLocale } from '../locale-context';
import { BackControl, type BackControlProps } from './back-control';
export { HeaderTabs } from '@beirut-time/ui';

/** One of the header's actions. A long name shows as a tip when the button shows its
 *  icon alone (a phone, a crowded row). */
export type HeaderAction = { id: string; label: string; icon: LucideIcon; primary?: boolean; disabled?: boolean; busy?: boolean; onSelect?: () => void; phoneLabel?: string };
export type HeaderSearch = { label: string; placeholder: string; value: string; onChange: (value: string) => void };

export type PageHeaderProps = {
  title: ReactNode;
  /** The count line under the title. */
  count?: ReactNode;
  /** A short line under the title, at the count's size. Longer prose belongs in the page body. */
  sub?: ReactNode;
  /** The lead line holds one of two things: a back control to where the page was
   *  reached from, or a family bar of the page's sibling pages. */
  back?: BackControlProps;
  family?: ReactNode;
  /** Older call sites' lead: a link back becomes the back control, words become the
   *  sub-line (`leadSlot`). */
  lead?: ReactNode;
  media?: ReactNode;
  tag?: ReactNode;
  actions?: ReactNode | readonly HeaderAction[];
  tools?: ReactNode;
  views?: ReactNode;
  search?: HeaderSearch;
  tabs?: ReactNode;
  status?: ReactNode;
  notice?: ReactNode;
};

/** The words a part shows, without the parts hidden from assistive technology. */
function words(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(words).join('');
  if (isValidElement<{ children?: ReactNode; 'aria-hidden'?: unknown }>(node)) {
    const hidden = node.props['aria-hidden'];
    return hidden === true || hidden === 'true' ? '' : words(node.props.children);
  }
  return '';
}

/** A label that already says "Back to" the place is read as it is. */
const SAYS_BACK = /^(?:back\b|العودة|عودة|رجوع)/i;

/** Where an older call site's lead goes: a link back is the back control (named by the
 *  link's own words), anything else is the short sub-line. */
export function leadSlot(lead: ReactNode): { back?: BackControlProps; sub?: ReactNode } {
  if (lead == null || typeof lead === 'boolean' || lead === '') return {};
  if (isValidElement<{ href?: unknown; children?: ReactNode }>(lead) && typeof lead.props.href === 'string') {
    const label = words(lead.props.children).trim();
    return { back: { href: lead.props.href, label, say: SAYS_BACK.test(label) ? 'whole' : 'aloud' } };
  }
  return { sub: lead };
}

const isActionList = (actions: PageHeaderProps['actions']): actions is readonly HeaderAction[] =>
  Array.isArray(actions) && actions.every(item => item != null && typeof item === 'object' && !isValidElement(item) && 'icon' in item);

/** The header's action buttons. On a phone the others show their icons alone (their
 *  names as tips) and the primary keeps its words, or its shorter phone words. */
export function HeaderActionButtons({ actions }: { actions: readonly HeaderAction[] }) {
  return <>{actions.map(action => {
    const Icon = action.icon;
    return <Button key={action.id} size="sm" variant={action.primary ? 'default' : 'outline'} className={action.primary ? 'bt-header-act bt-header-act-primary' : 'bt-header-act'}
      aria-label={action.label} busy={action.busy} disabled={action.disabled} onClick={action.onSelect}>
      <Icon aria-hidden="true"/>
      <span className={action.primary && action.phoneLabel ? 'bt-header-act-label bt-header-act-label-desk' : 'bt-header-act-label'}>{action.label}</span>
      {action.primary && action.phoneLabel && <span className="bt-header-act-label bt-header-act-label-phone">{action.phoneLabel}</span>}
    </Button>;
  })}</>;
}

/* ---------------------------------------------------------------------------
   A page's first visit in a session
   ------------------------------------------------------------------------- */
const VISITED = 'bt-visited:';
const remembered = new Set<string>();
function visited(page: string) {
  try { return sessionStorage.getItem(VISITED + page) !== null; } catch { return remembered.has(page); }
}
function markVisited(page: string) {
  remembered.add(page);
  try { sessionStorage.setItem(VISITED + page, '1'); } catch { /* A browser that blocks storage keeps one arrival per page load. */ }
}
/** True for the whole of a page's first visit in this tab's session, false on every
 *  later visit. Clearing the session's storage (signing out) starts it over. */
export function useFirstVisitOfSession(page: string): boolean {
  const [first] = useState(() => !visited(page));
  useEffect(() => markVisited(page), [page]);
  return first;
}

/* ---------------------------------------------------------------------------
   The still-trying line
   ------------------------------------------------------------------------- */
/** The mark for a load the shell runs beside every page (a count in the navigation,
 *  say): pass it as a query's `meta`, and its retries never raise the page's line. */
export const BACKGROUND_LOAD = { background: true } as const;
/** A load the page itself shows: some active viewer of it is not marked as background. */
export function isPageLoad(query: Query): boolean {
  return query.observers.some(observer => {
    const enabled = observer.options.enabled;
    const active = typeof enabled === 'function' ? enabled(query) : enabled !== false;
    return active && observer.options.meta?.background !== true;
  });
}
/** A load with nothing to show yet that has failed at least once and is trying again. */
export function isLoadRetrying(query: Query): boolean {
  const { data, fetchStatus, fetchFailureCount } = query.state;
  return data === undefined && fetchStatus === 'fetching' && fetchFailureCount > 0;
}
/** Whether any of the page's own active loads is being retried, read from the cache. */
export const pageLoadRetrying = (cache: QueryCache) => cache.findAll({ type: 'active', predicate: isPageLoad }).some(isLoadRetrying);
const unsubscribed = () => () => {};
/** Whether one of the page's own loads is being retried. Read through the context, so
 *  a header drawn outside a query provider never shows the line. */
export function useLoadRetrying(): boolean {
  const cache = useContext(QueryClientContext)?.getQueryCache();
  const subscribe = useMemo(() => (cache ? (change: () => void) => cache.subscribe(change) : unsubscribed), [cache]);
  const read = useCallback(() => (cache ? pageLoadRetrying(cache) : false), [cache]);
  return useSyncExternalStore(subscribe, read, () => false);
}
const STILL_TRYING = { en: 'Still trying to reach the server', ar: 'ما زلنا نحاول الوصول إلى الخادم' } as const;

/* ---------------------------------------------------------------------------
   The header
   ------------------------------------------------------------------------- */
/** One header geometry for real pages, first answers and the starting template. */
export function PageHeader({ title, count, sub, back, family, lead, media, tag, actions, tools, views, search, tabs, status, notice }: PageHeaderProps) {
  const wrap = useRef<HTMLDivElement>(null), row = useRef<HTMLDivElement>(null), card = useRef<HTMLElement>(null);
  const tip = useHeaderTips(wrap), fit = useTitleFit(row);
  const locale = useLocale();
  const retrying = useLoadRetrying();
  const first = useFirstVisitOfSession(usePathname() ?? '');
  // The card rises in on a page's first visit of the session only; on later visits it
  // is already in place before it paints.
  useLayoutEffect(() => {
    const head = card.current;
    if (first || !head || typeof head.getAnimations !== 'function' || typeof CSSAnimation === 'undefined') return;
    for (const animation of head.getAnimations()) if (animation instanceof CSSAnimation) animation.finish();
  }, [first]);
  const older = leadSlot(lead);
  const backTo = back ?? older.back;
  const line = sub ?? older.sub;
  const leading = backTo ? <BackControl href={backTo.href} nested={backTo.nested} label={backTo.label} say={backTo.say} onBack={backTo.onBack}/> : family;
  return <div ref={wrap} className="bt-page-header bt-header hx-wrap hx-sys hx-onpage"><TipBubble tip={tip}/>
    <div className="bt-header-zone"><StickyHeader wrap={wrap}/>
      <header ref={card} className="bt-header-panel hx-head" data-opt="A" data-nav={tabs ? '' : undefined}>
        {leading && <div className="bt-header-lead">{leading}</div>}
        <div ref={row} className="bt-header-titlerow" data-media={media ? '' : undefined} data-fit={fit || undefined}>
          <div className="bt-header-ident">
            {media && <div className="bt-header-media">{media}</div>}
            <div className="bt-header-tblock">
              <div className="bt-header-titleline"><h1 id="page-title" className="bt-header-title">{title}</h1>{tag}</div>
              {count != null && count !== false && <p className="bt-header-count">{count}</p>}
              {line != null && line !== false && <p className="bt-header-sub">{line}</p>}
            </div>
          </div>
          <div className="bt-header-actions">{isActionList(actions) ? <HeaderActionButtons actions={actions}/> : actions}</div>
        </div>
        {views && <div className="bt-header-row bt-header-views"><div className="bt-header-scroll bt-header-group">{views}</div></div>}
        {(tools || search) && <div className="bt-header-row bt-header-tools">
          {search && <div className="bt-header-search"><Search aria-hidden="true" className="bt-header-search-icon"/>
            <Input type="search" inputMode="search" label={search.label} placeholder={search.placeholder} value={search.value} onValueChange={search.onChange}/></div>}
          {tools}
        </div>}
        {tabs && <div className="bt-header-nav hx-navrow" data-bt-glance="">{tabs}</div>}
      </header>
      {(status || retrying) && <div className="bt-header-status">{retrying && <p className="bt-header-retry" role="status">{STILL_TRYING[locale]}</p>}{status}</div>}
      {notice}
    </div>
  </div>;
}

export function PageFrame({ children }: { children: ReactNode }) { return <section className="bt-page" aria-labelledby="page-title">{children}</section>; }
export function PageBody({ children }: { children: ReactNode }) { return <div className="bt-page-body">{children}</div>; }

/** The loading frame: the header's own card at its final size, with placeholders in the
 *  title and count lines, and rows standing in for the body. */
export function PageLoading({ label }: { label: string }) {
  return <section className="bt-page bt-page-wait" role="status" aria-label={label} aria-busy="true">
    <div className="bt-page-header bt-header hx-wrap hx-sys hx-onpage"><div className="bt-header-zone">
      <div className="bt-header-panel hx-head" data-opt="A"><div className="bt-header-titlerow"><div className="bt-header-ident"><div className="bt-header-tblock">
        <div className="bt-header-titleline"><span className="bt-header-title"><Skeleton size="title"/></span></div>
        <span className="bt-header-count"><Skeleton/></span>
      </div></div></div></div>
    </div></div>
    <div className="bt-page-body"><RowSkeleton/><RowSkeleton/><RowSkeleton/></div>
  </section>;
}
