'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { WifiOff } from 'lucide-react';
import { Button, Card, toast } from '@beirut-time/ui/foundation';
import type { Locale } from '@/lib/i18n';
import { SHELL_COPY } from './copy';

const subscribeOnline = (run:()=>void)=>{window.addEventListener('online',run);window.addEventListener('offline',run);return()=>{window.removeEventListener('online',run);window.removeEventListener('offline',run);};};
const isOnline = ()=>navigator.onLine !== false;
/** A recheck holds its spinner long enough to read as a real check, never a flicker. */
export const RECHECK_MS = 900;

/** The offline card pinned to the top of the content frame. When the connection comes back the card leaves and a short toast says so.
 * The spoken line is always on the page and only its words change, so a screen reader announces the first loss of connection too. */
export function ConnectivityBanner({locale}:{locale:Locale}) {
  const t = SHELL_COPY[locale];
  const online = useSyncExternalStore(subscribeOnline,isOnline,()=>true);
  const wasOnline = useRef(true);
  const [checking,setChecking] = useState(false), [still,setStill] = useState(false);
  const timer = useRef<number|undefined>(undefined);
  useEffect(()=>()=>window.clearTimeout(timer.current),[]);
  useEffect(()=>{
    if (online && !wasOnline.current) {
      // Every new loss of connection starts fresh, with no recheck left over from the last one.
      window.clearTimeout(timer.current);setChecking(false);setStill(false);
      toast.success(t.backOnline,{id:'bt-connectivity'});
    }
    wasOnline.current = online;
  },[online,t]);
  const recheck = ()=>{
    setChecking(true);setStill(false);
    timer.current = window.setTimeout(()=>{setChecking(false);setStill(!isOnline());},RECHECK_MS);
  };
  const detail = still ? t.stillOffline : t.offlineBody;
  return <>
    <p role="status" className="bt-sr-only">{online ? null : `${t.offline} ${detail}`}</p>
    {!online && <Card as="section" className="bt-shell-connectivity" aria-label={t.offline}>
      <WifiOff className="bt-shell-connectivity-glyph" aria-hidden="true"/>
      <p className="bt-shell-connectivity-text" aria-hidden="true"><strong>{t.offline}</strong> <span>{detail}</span></p>
      <Button variant="outline" size="sm" raised busy={checking} onClick={recheck}>{t.retry}</Button>
    </Card>}
  </>;
}
