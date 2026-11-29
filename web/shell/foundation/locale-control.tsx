'use client';
import { flushSync } from 'react-dom';
import { Languages } from 'lucide-react';
import type { Locale } from '@beirut-time/i18n';
import { Button } from '@beirut-time/ui/foundation';
import { prefersReducedMotion, readMotionToken } from '@beirut-time/ui/motion';
import { useLocale, useLocaleChange } from '../locale-context';

type Transition = {finished:Promise<void>};
type TransitionDocument = Document & {startViewTransition?:(update:()=>Promise<void>)=>Transition};
/** The shell sends this once a new language's server copy has merged in. */
export const LOCALE_SETTLED = 'bt:locale-settled';
/** The old language never holds the screen longer than this while copy loads. */
const SETTLE_LIMIT = 900;

function settled(view:Window,next:Locale):Promise<void> {
  return new Promise(resolve=>{
    const done = ()=>{view.clearTimeout(timer);view.removeEventListener(LOCALE_SETTLED,hear);resolve();};
    const hear = (event:Event)=>{if ((event as CustomEvent<Locale>).detail === next) done();};
    const timer = view.setTimeout(done,SETTLE_LIMIT);
    view.addEventListener(LOCALE_SETTLED,hear);
  });
}

/** One cross-fade carries the whole switch: the current language holds still
 * until the next one is mirrored and filled in, then the two blend on the
 * theme's pacing. Reduced motion, or no snapshot support, switches in place. */
export function switchLocale(changeLocale:(next:Locale)=>void,next:Locale):void {
  const doc = typeof document === 'undefined' ? undefined : document as TransitionDocument;
  if (!doc || typeof doc.startViewTransition !== 'function' || prefersReducedMotion() || !(readMotionToken('--bt-locale-fade') ?? readMotionToken('--bt-motion-theme'))) {
    changeLocale(next);
    return;
  }
  const root = doc.documentElement;
  root.setAttribute('data-bt-theme-transition','');
  try {
    const ready = settled(window,next);
    const transition = doc.startViewTransition(async()=>{flushSync(()=>changeLocale(next));await ready;});
    void transition.finished.catch(()=>{}).finally(()=>root.removeAttribute('data-bt-theme-transition'));
  } catch {
    root.removeAttribute('data-bt-theme-transition');
    changeLocale(next);
  }
}

export function LocaleControl({locale: fallback = 'en'}: {locale?: Locale}) {
  const locale = useLocale(fallback), changeLocale = useLocaleChange();
  const other = locale === 'en' ? 'ar' : 'en';
  return <Button className="bt-locale-control bt-destination bt-destination-foot" variant="ghost" onClick={() => switchLocale(changeLocale,other)}>
    <Languages className="bt-shell-foot-glyph" aria-hidden="true"/><span lang={other}>{other === 'ar' ? 'العربية' : 'English'}</span>
  </Button>;
}
