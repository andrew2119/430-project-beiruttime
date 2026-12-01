'use client';
import { useRef, type ReactNode } from 'react';
import { StickyHeader } from '../sticky-header';
import { TipBubble, useHeaderTips, useTitleFit } from '../header-tips';
import { Card, RowSkeleton, Skeleton } from '@beirut-time/ui/foundation';
import { useLocale } from '../locale-context';
import { BackControl, type Back } from './back';

/** One header geometry for real pages, first answers and the starting template. */
export function PageHeader({title,back,lead,count,actions,tools,tabs,notice}: {title:string;back?:Back;lead?:string;count?:ReactNode;actions?:ReactNode;tools?:ReactNode;tabs?:ReactNode;notice?:ReactNode}) {
  const wrap = useRef<HTMLDivElement>(null), row = useRef<HTMLDivElement>(null);
  const tip = useHeaderTips(wrap), fit = useTitleFit(row), locale = useLocale();
  return <div ref={wrap} className="bt-page-header hx-wrap hx-sys hx-onpage"><TipBubble tip={tip}/><StickyHeader wrap={wrap}/><div className="hx-zone">
    <header className="hx-head" data-opt="A" data-nav={tabs ? '' : undefined}>
      {(back || lead) && <div className="hx-lead">{back && <BackControl locale={locale} {...back}/>}{lead}</div>}
      <div ref={row} className="hx-titlerow" data-fit={fit || undefined} data-bt-fit-ready={fit === null ? undefined : ''}>
        <div className="hx-ident"><div className="hx-tblock"><div className="hx-titleline"><h1 id="page-title" className="hx-title">{title}</h1></div>{count != null && <p className="hx-count">{count}</p>}</div></div>
        <div className="hx-actions">{actions}</div>
      </div>
      {tools && <div className="hx-row hx-tools-row">{tools}</div>}
      {tabs && <div className="hx-navrow" data-bt-glance="first">{tabs}</div>}
    </header>{notice}
  </div></div>;
}
export function PageFrame({children}: {children:ReactNode}) { return <section className="bt-page" aria-labelledby="page-title">{children}</section>; }
export function PageBody({children}: {children:ReactNode}) { return <div className="bt-page-body">{children}</div>; }
/** The four page shapes a loading frame can take: rows, a grid of tiles, one item's picture and facts, or a form. */
export type PageShape = 'list'|'grid'|'detail'|'form';
const counts = (n:number) => Array.from({length:n}, (_, i) => i);
/** Shared shapes reserve the same title/body slots, never a blank replacement. */
export function PageLoading({label, shape = 'list'}: {label:string; shape?:PageShape}) {
  return <section className="bt-page bt-page-wait" data-shape={shape} role="status" aria-label={label} aria-busy="true"><div className="bt-page-header"><Skeleton size="title"/><Skeleton/></div><div className="bt-page-body" aria-hidden="true">
    {shape === 'list' && counts(3).map(i => <RowSkeleton key={i}/>)}
    {shape === 'grid' && <div className="bt-page-wait-grid">{counts(6).map(i => <div key={i} className="bt-page-wait-tile"><Skeleton size="card" className="bt-page-wait-picture"/><Skeleton size="title"/><Skeleton/></div>)}</div>}
    {shape === 'detail' && <div className="bt-page-wait-split"><Skeleton size="card" className="bt-page-wait-picture"/><div className="bt-page-wait-facts"><Skeleton size="title"/>{counts(4).map(i => <Skeleton key={i}/>)}<Skeleton className="bt-page-wait-field"/></div></div>}
    {shape === 'form' && <Card kind="form" className="bt-page-wait-sheet">{counts(4).map(i => <div key={i} className="bt-page-wait-row"><Skeleton className="bt-page-wait-label"/><Skeleton className="bt-page-wait-field"/></div>)}</Card>}
  </div></section>;
}
