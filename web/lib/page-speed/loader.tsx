'use client';

import dynamic from 'next/dynamic';

const WarmingUnavailable = () => null;
// The engine is its own chunk and starts after the page has hydrated; until it takes
// over, links keep the router's own prefetch (./running.ts).
const LazyPageWarming = dynamic(() => import('./mount').then(module => module.PageWarmingMount, () => WarmingUnavailable), {ssr: false});

export function PageWarmingLoader() {
  return <LazyPageWarming/>;
}
