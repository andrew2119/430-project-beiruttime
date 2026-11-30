'use client';
import { useRef, type ComponentType, type ReactNode } from 'react';
import { StickyHeader } from '../sticky-header';
import { TipBubble, useHeaderTips, useTitleFit } from '../header-tips';
export { HeaderTabs } from '@beirut-time/ui';
import * as StateParts from '@beirut-time/ui/foundation';
import { Button, RowSkeleton, Skeleton } from '@beirut-time/ui/foundation';
import { CircleAlert, FileQuestion, LoaderCircle } from 'lucide-react';
import type { Locale } from '@/lib/i18n';
import { usePageTitle } from './page-title';

/** One header geometry for real pages, first answers and the starting template. */
type HeaderToolset = {search?: ReactNode; filters?: ReactNode; secondary?: ReactNode};
type PrimaryAction = {label: string; icon: ReactNode; onClick: () => void; disabled?: boolean; busy?: boolean};
type HeaderSlots = {title:string;lead?:string;count?:ReactNode;actions?:ReactNode;primaryAction?:PrimaryAction;tabs?:ReactNode;notice?:ReactNode};
export type PageHeaderProps = HeaderSlots & ({tools?:ReactNode;toolset?:never} | {tools?:never;toolset:HeaderToolset});

export function PageHeader({title,lead,count,actions,primaryAction,tools,toolset,tabs,notice}: PageHeaderProps) {
  const wrap = useRef<HTMLDivElement>(null), row = useRef<HTMLDivElement>(null);
  const tip = useHeaderTips(wrap), fit = useTitleFit(row);
  return <div ref={wrap} className="bt-page-header hx-wrap hx-sys hx-onpage"><TipBubble tip={tip}/><StickyHeader wrap={wrap}/><div className="hx-zone">
    <header className="hx-head" data-opt="A" data-nav={tabs ? '' : undefined}>
      {lead && <div className="hx-lead">{lead}</div>}
      <div ref={row} className="hx-titlerow" data-fit={fit || undefined}>
        <div className="hx-ident"><div className="hx-tblock"><div className="hx-titleline"><h1 id="page-title" className="hx-title">{title}</h1></div>{count != null && <p className="hx-count bt-number">{count}</p>}</div></div>
        <div className="hx-actions">{actions}{primaryAction && <span data-bt-header-action="">
          <Button variant="outline" aria-label={primaryAction.label} busy={primaryAction.busy} disabled={primaryAction.disabled} onClick={primaryAction.onClick}>
            <span className="bt-header-action-icon" aria-hidden="true">{primaryAction.icon}</span><span className="bt-header-action-label">{primaryAction.label}</span>
          </Button>
        </span>}</div>
      </div>
      {(tools || toolset) && <div className="hx-row hx-tools-row">{toolset ? <div className="bt-header-toolset">
        {toolset.search && <div className="bt-header-search">{toolset.search}</div>}
        {toolset.filters && <div className="bt-header-filters">{toolset.filters}</div>}
        {toolset.secondary && <div className="bt-header-secondary">{toolset.secondary}</div>}
      </div> : tools}</div>}
      {tabs && <div className="hx-navrow" data-bt-glance="page">{tabs}</div>}
    </header>{notice}
  </div></div>;
}
export function PageFrame({children}: {children:ReactNode}) { return <section className="bt-page" aria-labelledby="page-title">{children}</section>; }
export function PageBody({children}: {children:ReactNode}) { return <div className="bt-page-body">{children}</div>; }
export function BoundaryTitle({title, locale}: {title: string; locale: Locale}) {
  usePageTitle(title, locale);
  return null;
}
type RecoveryProps = {kind: 'error' | 'not-found'; title: string; body: string; headingId?: string; children?: ReactNode};
function controlExport<Props>(name: 'RecoveryFrame' | 'RetryNotice') {
  const value: unknown = Object.hasOwn(StateParts, name) ? Reflect.get(StateParts, name) : undefined;
  return typeof value === 'function' ? value as ComponentType<Props> : undefined;
}
const ControlsRecovery = controlExport<RecoveryProps>('RecoveryFrame');
const ControlsRetry = controlExport<{children: string}>('RetryNotice');

/** The root can still recover before the shared control export is available. */
export function RecoveryFace({kind, title, body, headingId = 'page-title', children}: RecoveryProps) {
  if (ControlsRecovery) return <ControlsRecovery kind={kind} title={title} body={body} headingId={headingId}>{children}</ControlsRecovery>;
  const Icon = kind === 'not-found' ? FileQuestion : CircleAlert;
  return <div className="bt-recovery-frame"><section className="bt-state" data-kind={kind} role={kind === 'error' ? 'alert' : undefined}>
    <span className="bt-state-icon" aria-hidden="true"><Icon/></span>
    <div className="bt-state-copy"><h1 id={headingId} className="bt-heading">{title}</h1><p className="bt-text">{body}</p></div>
    {children && <div className="bt-state-actions">{children}</div>}
  </section></div>;
}

export function ForegroundRetryNotice({children}: {children: string}) {
  if (ControlsRetry) return <ControlsRetry>{children}</ControlsRetry>;
  return <p className="bt-retry-notice" role="status"><LoaderCircle className="bt-retry-notice-mark" aria-hidden="true"/>
    <span className="bt-retry-notice-copy">{children}</span></p>;
}

/** Shared shapes reserve the same title/body slots, never a blank replacement. */
export function PageLoading({label,title,lead=false,tools=false,count=false,actions=0,rows=3,body}: {label:string;title?:string;lead?:boolean;tools?:boolean;count?:boolean;actions?:number;rows?:number;body?:ReactNode}) {
  return <section className="bt-page bt-page-wait" data-bt-page-wait="">
    {title && <h1 className="sr-only" data-bt-wait-heading="">{title}</h1>}
    <div role="status" aria-label={label} aria-busy="true">
      <div className="bt-page-header hx-wrap hx-sys hx-onpage" aria-hidden="true"><div className="hx-zone"><div className="hx-head" data-opt="A">
        {lead && <div className="hx-lead"><Skeleton/></div>}
        <div className="hx-titlerow"><div className="hx-ident"><div className="hx-tblock">
          <div className="hx-titleline"><Skeleton size="title"/></div>{count && <div className="hx-count"><Skeleton/></div>}
        </div></div><div className="hx-actions">{Array.from({length: Math.max(0, Math.min(4, actions))}, (_, index) =>
          <span key={index} className="bt-header-action-wait"><Skeleton/></span>)}</div></div>
        {tools && <div className="hx-row hx-tools-row"><Skeleton/></div>}
      </div></div></div>
      <PageBody>{body ?? Array.from({length:Math.max(0,Math.min(12,rows))}, (_, index) => <RowSkeleton key={index}/>)}</PageBody>
    </div>
  </section>;
}
