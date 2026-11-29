'use client';
import { useEffect, useRef } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useAccessContext } from '@/shell/access-context';
import { usePageReadScope } from './provider';
import { refreshPageReads } from './read';
import { startPageWarming, type PageEngine } from './engine';
import { setPageWarmingRunning } from './running';
import { onViewShown, watchViewShown } from './shown';

/** Starts the engine once per access scope, refreshes a view shown again behind its
 * content, and, whenever the address changes, looks at the links in view again and
 * refreshes what stays on screen and is no longer fresh. */
export function PageWarmingMount() {
  const router = useRouter(), scope = usePageReadScope();
  const {fingerprint} = useAccessContext();
  const person = useRef<string | null>(fingerprint ?? null);
  useEffect(() => {person.current = fingerprint ?? null;}, [fingerprint]);

  const engine = useRef<PageEngine | null>(null);
  useEffect(() => {
    const started = startPageWarming({router, scope, person: () => person.current, onTakeOver: () => setPageWarmingRunning(true)});
    engine.current = started;
    const release = onViewShown(() => refreshPageReads(scope));
    const unwatch = watchViewShown(document);
    return () => {
      unwatch();
      release();
      started.stop();
      engine.current = null;
      setPageWarmingRunning(false);
    };
  }, [router, scope]);

  const address = `${usePathname()}?${useSearchParams()}`;
  const arrivedAt = useRef(address);
  useEffect(() => {
    if (arrivedAt.current === address) return;
    arrivedAt.current = address;
    engine.current?.look();
    refreshPageReads(scope);
  }, [address, scope]);
  return null;
}
