'use client';

import { useCallback, useId, useState, type MouseEvent, type ReactNode } from 'react';
import { Button } from './button';
import { cn } from '../utils';
import { scrollRegionKey } from './scroll-keys';
/* eslint jsx-a11y/no-noninteractive-element-interactions: "error" */

/** Overscroll is contained only when the box actually has somewhere to scroll.
 * A box with rows waiting past its top or bottom edge marks that edge
 * (`data-edge-start`, `data-edge-end`) for the box that holds it to draw;
 * the scroll box draws a flat hairline there, never a fade. Its height is the
 * `--bt-scroll-max` the section sets. */
export function ScrollRegion({label,children,className,id,axis = 'vertical'}: {label:string;children:ReactNode;className?:string;id?:string;axis?:'vertical'|'horizontal'|'both'}) {
  const attach = useCallback((node:HTMLDivElement | null) => {
    if (!node) return;
    const measure = () => {
      const down = axis !== 'horizontal' && node.scrollHeight > node.clientHeight+1, across = axis !== 'vertical' && node.scrollWidth > node.clientWidth+1;
      node.toggleAttribute('data-overflow',down || across);node.toggleAttribute('data-overflow-y',down);node.toggleAttribute('data-overflow-x',across);
      node.toggleAttribute('data-edge-start',down && node.scrollTop > 1);node.toggleAttribute('data-edge-end',down && node.scrollTop+node.clientHeight < node.scrollHeight-1);
      node.tabIndex = down || across ? 0 : -1;
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    if (node.firstElementChild) observer.observe(node.firstElementChild);
    node.addEventListener('scroll',measure,{passive:true});
    return () => {observer.disconnect();node.removeEventListener('scroll',measure);};
  }, [axis]);
  // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- This named overflow viewport handles portable scroll keys only when it owns focus; it is not a button.
  return <div ref={attach} id={id} role="region" aria-label={label} data-axis={axis} onKeyDown={scrollRegionKey} className={cn('bt-scroll-region', className)}><div className="bt-scroll-content">{children}</div></div>;
}

export function Fold({label, open, onOpenChange, children, raised = false}: {label:string; open:boolean; onOpenChange:(open:boolean)=>void; children:ReactNode; raised?:boolean}) {
  const id = useId(), [input, setInput] = useState<'pointer'|'keyboard'|'none'>('none');
  const toggle = (event: MouseEvent<HTMLButtonElement>) => {setInput(event.detail === 0 ? 'keyboard' : 'pointer'); onOpenChange(!open);};
  return <section className="bt-fold-group">
    {raised ? <Button raised id={`${id}-trigger`} variant="ghost" aria-controls={id} aria-expanded={open} onClick={toggle}>{label}</Button> :
      <Button id={`${id}-trigger`} variant="ghost" aria-controls={id} aria-expanded={open} onClick={toggle}>{label}</Button>}
    <div id={id} className="bt-fold" data-state={open ? 'open' : 'closed'} data-bt-motion-input={input} role="region" aria-labelledby={`${id}-trigger`} aria-hidden={open ? undefined : true} inert={open ? undefined : true}>
      <div className="bt-fold-content"><div className="bt-fold-body">{children}</div></div>
    </div>
  </section>;
}

/** How many entries a growing list shows before "Show all (N)". */
export const GROWING_LIST_LATEST = 3;
export type GrowingEntry = {key:string; content:ReactNode};
/** A list that keeps growing (bids, payments, messages, history): its latest
 * few entries always show, and the button under them opens the rest inside a
 * fixed-height area with its own scroll, so the card that holds it never
 * stretches. The rest stays mounted but inert while closed, so it folds shut
 * as smoothly as it opens. `showAll` names the true count, a folded line's
 * entries included, such as "Show all (12)". */
export function GrowingList({entries, label, showAll, showLatest, latest = GROWING_LIST_LATEST, className}: {entries:readonly GrowingEntry[]; label:string; showAll:string; showLatest:string; latest?:number; className?:string}) {
  const id = useId(), [open, setOpen] = useState(false), [input, setInput] = useState<'pointer'|'keyboard'|'none'>('none');
  const first = entries.slice(0, latest), rest = entries.slice(latest);
  const items = (part:readonly GrowingEntry[]) => <ul className="bt-growing-list-entries">{part.map(entry => <li key={entry.key} className="bt-growing-list-entry">{entry.content}</li>)}</ul>;
  return <div className={cn('bt-growing-list', className)}>
    {items(first)}
    {rest.length > 0 && <>
      <div id={id} className="bt-fold bt-growing-list-fold" data-state={open ? 'open' : 'closed'} data-bt-motion-input={input} aria-hidden={open ? undefined : true} inert={open ? undefined : true}>
        <div className="bt-fold-content"><ScrollRegion label={label} className="bt-growing-list-rest">{items(rest)}</ScrollRegion></div>
      </div>
      <Button raised variant="outline" size="sm" className="bt-growing-list-more" aria-controls={id} aria-expanded={open} onClick={event => {setInput(event.detail === 0 ? 'keyboard' : 'pointer'); setOpen(was => !was);}}>{open ? showLatest : showAll}</Button>
    </>}
  </div>;
}

/** Repeated actions folded into one line: neighbours that `same` calls one
 * action (the same action on the same day) become one entry with a count. */
export function foldRepeats<T>(items:readonly T[], same:(a:T, b:T) => boolean):{item:T; count:number}[] {
  const folded:{item:T; count:number}[] = [];
  for (const item of items) {
    const last = folded.at(-1);
    if (last && same(last.item, item)) last.count += 1;
    else folded.push({item, count:1});
  }
  return folded;
}
