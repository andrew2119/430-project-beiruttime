'use client';
import { useEffect, useRef } from 'react';
import { shellPath } from '@/shell/foundation/path';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { usePageReadScope } from './provider';
import { refreshPageReads } from './read';
import { startPageWarming } from './engine';
import { setPageWarmingRunning } from './running';
export function PageWarmingMount() {
  const router = useRouter(), scope = usePageReadScope(), path = usePathname(), query = useSearchParams().toString();
  const engine = useRef<ReturnType<typeof startPageWarming>|null>(null);
  const activePath = shellPath(path ?? '/');
  const previous = useRef({path: activePath, address: `${path}?${query}`});
  useEffect(() => {
    const running = startPageWarming(router, scope, document, () => setPageWarmingRunning(true));
    engine.current = running;
    return () => {running.stop();engine.current = null;setPageWarmingRunning(false);};
  }, [router, scope]);
  useEffect(() => {
    const address = `${path}?${query}`, before = previous.current;
    if (before.address === address) return;
    previous.current = {path: activePath, address};
    engine.current?.look();
    if (before.path !== activePath) refreshPageReads(scope);
  }, [path, query, activePath, scope]);
  return null;
}
