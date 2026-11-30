import type { ReactNode } from 'react';
import { Info, Inbox, type LucideIcon } from 'lucide-react';
import { CardHead as FoundationCardHead, State } from './foundation/state';
import { Skeleton } from './skeleton';

/** The workspace card heading: the foundation heading with its tone icon,
 * keeping the `buyer-card-head` hook page sheets still select. */
export function CardHead({title,icon=Inbox,count}:{title:string;icon?:LucideIcon;count?:ReactNode}) {
  return <FoundationCardHead className="buyer-card-head" title={title} icon={icon} count={count}/>;
}
/** A compact empty, unavailable or error state inside a card, announced when
 * it appears; an error is an alert. */
export function SectionState({title,body,children,kind='empty',icon=Inbox}:{title:string;body?:ReactNode;children?:ReactNode;kind?:'empty'|'error'|'locked';icon?:LucideIcon}) {
  return <State className="buyer-section-state" kind={kind} icon={icon} title={title} body={body} live>{children}</State>;
}
export function LoadingRows({label}:{label:string}) {
  return <div className="buyer-loading" role="status" aria-label={label}><span className="sr-only">{label}</span><Skeleton/><Skeleton/><Skeleton/></div>;
}
/** Shared HeaderNotice: a calm icon and two-line fact, never an accent stripe. */
export function Notice({children}:{children:ReactNode}) {
  return <div className="hx-notice buyer-notice"><span className="hx-notice-icon"><Info aria-hidden="true"/></span><div className="hx-notice-copy">{children}</div></div>;
}
