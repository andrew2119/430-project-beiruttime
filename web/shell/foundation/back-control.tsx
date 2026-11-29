'use client';
/* The shared back control for page headers: a mark and the destination's name. A plain
 * press returns the way a shop does: history back when the previous entry is the
 * destination, otherwise the destination's last-used address (tab and filters
 * included) at the place it was left (`goBack` in return-memory.tsx, preloaded at idle
 * so the first press downloads nothing). A modified press keeps the link's own
 * behaviour, such as opening the destination in a new tab.
 *
 * Its arrival mark follows the destination: a page whose tabs count as it (`nested`)
 * is reached within its section, so the header stays still; any other is a return,
 * faded in as one piece. */
import { useEffect, type MouseEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { useLocale } from '../locale-context';
import type { BackTarget } from './return-memory';

/** The site's memory of places, one import for the press and its warm-up. */
const loadMemory = () => import('./return-memory');

const BACK_TO = { en: 'Back to ', ar: 'العودة إلى ' } as const;

export type BackControlProps = BackTarget & {
  /** The destination's name ("Watches", a seller's name), read as "Back to" the name. */
  label: string;
  /** How "Back to" is said: read aloud only (the default), shown on screen too, or not
   *  at all because the label already says the whole thing ("Back to watches"). */
  say?: 'aloud' | 'shown' | 'whole';
  /** Runs on a plain press, just before the step back. */
  onBack?: () => void;
};

export function BackControl({href, nested = false, label, say = 'aloud', onBack}: BackControlProps) {
  const router = useRouter();
  const locale = useLocale();
  useEffect(()=>{
    const load = ()=>void loadMemory().catch(()=>undefined);
    if (typeof requestIdleCallback === 'function') {const idle = requestIdleCallback(load,{timeout:2000});return ()=>cancelIdleCallback(idle);}
    const timer = setTimeout(load,2000);
    return ()=>clearTimeout(timer);
  },[]);
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    // The browser opens the destination elsewhere: nothing leaves this page.
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.defaultPrevented) return;
    event.preventDefault();
    onBack?.();
    loadMemory().then(memory=>memory.goBack(router,{href,nested}),()=>router.push(href));
  };
  const prefix = BACK_TO[locale];
  return <Link href={href} prefetch={false} className="bt-header-back" data-arrive={nested ? 'within' : 'return'} onClick={onClick}>
    <ArrowLeft aria-hidden="true" className="bt-header-back-mark"/>
    <span className="bt-header-back-name">{say === 'shown' ? prefix : say === 'aloud' ? <span className="sr-only">{prefix}</span> : null}{label}</span>
  </Link>;
}
