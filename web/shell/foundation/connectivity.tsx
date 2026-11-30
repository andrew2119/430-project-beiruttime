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

/** The offline card pinned to the top of the content frame. When the connection comes back the card leaves and a short toast says so. */
export function ConnectivityBanner({locale}:{locale:Locale}) {
  const online = useSyncExternalStore(subscribeOnline,isOnline,()=>true);
  const wasOnline = useRef(true);
  useEffect(()=>{
    if (online && !wasOnline.current) toast.success(SHELL_COPY[locale].backOnline,{id:'bt-connectivity'});
    wasOnline.current = online;
  },[online,locale]);
  return online ? null : <OfflineCard locale={locale}/>;
}

/** Mounted only while offline, so every new loss of connection starts with a fresh card. */
function OfflineCard({locale}:{locale:Locale}) {
  const t = SHELL_COPY[locale];
  const [checking,setChecking] = useState(false), [still,setStill] = useState(false);
  const timer = useRef<number|undefined>(undefined);
  useEffect(()=>()=>window.clearTimeout(timer.current),[]);
  const recheck = ()=>{
    setChecking(true);setStill(false);
    timer.current = window.setTimeout(()=>{setChecking(false);setStill(!isOnline());},RECHECK_MS);
  };
  return <Card as="section" className="bt-shell-connectivity" aria-label={t.offline}>
    <WifiOff className="bt-shell-connectivity-glyph" aria-hidden="true"/>
    <p role="status" className="bt-shell-connectivity-text"><strong>{t.offline}</strong> <span>{still ? t.stillOffline : t.offlineBody}</span></p>
    <Button variant="outline" size="sm" busy={checking} onClick={recheck}>{t.retry}</Button>
  </Card>;
}
