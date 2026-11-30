'use client';

import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import { IDLE_FALLBACK_MS, IDLE_TIMEOUT_MS } from './policy';

const WarmingUnavailable = () => null;
const DeferredPageWarming = dynamic(() => import('./mount').then(module => module.PageWarmingMount, () => WarmingUnavailable), {ssr: false});
export function useAfterPagePaint() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let cancel: (() => void) | undefined;
    const frame = requestAnimationFrame(() => {
      if (typeof requestIdleCallback === 'function' && typeof cancelIdleCallback === 'function') {
        const handle = requestIdleCallback(() => setReady(true), {timeout: IDLE_TIMEOUT_MS});
        cancel = () => cancelIdleCallback(handle);
      } else {
        const handle = setTimeout(() => setReady(true), IDLE_FALLBACK_MS);
        cancel = () => clearTimeout(handle);
      }
    });
    return () => {cancelAnimationFrame(frame);cancel?.();};
  }, []);
  return ready;
}
export function PageWarmingLoader() {
  return useAfterPagePaint() ? <DeferredPageWarming/> : null;
}
