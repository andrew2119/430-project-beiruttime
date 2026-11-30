'use client';
import { useEffect, useRef } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { usePageReadScope } from './provider';
import { refreshPageReads, refreshShownReads } from './read';
import { startPageWarming } from './engine';
import { setPageWarmingRunning } from './running';
import { onBackOnScreen, showPage } from './shown';
export function PageWarmingMount() {
  const router = useRouter(), scope = usePageReadScope(), path = usePathname(), query = useSearchParams().toString();
  const engine = useRef<ReturnType<typeof startPageWarming>|null>(null), previous = useRef(`${path}?${query}`);
  useEffect(()=>{const running = startPageWarming(router,scope);engine.current = running;setPageWarmingRunning(true, running.ownsGlance);return()=>{running.stop();engine.current = null;setPageWarmingRunning(false);};},[router,scope]);
  useEffect(()=>{const address = `${path}?${query}`;showPage();if (previous.current !== address) {previous.current = address;engine.current?.look();refreshPageReads(scope);}},[path,query,scope]);
  // Coming back to the tab asks again only for the answers on screen that have aged past their clock.
  useEffect(()=>onBackOnScreen(()=>refreshShownReads(scope)),[scope]);
  return null;
}
