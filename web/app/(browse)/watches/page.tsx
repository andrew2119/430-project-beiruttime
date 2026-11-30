import { Suspense } from 'react';
import SearchView from '@/features/discovery/search-view';
import { getLocale } from '@/shell/locale';
import { Skeleton } from '@beirut-time/ui/foundation';
import en from '@/features/discovery/en.json';
import ar from '@/features/discovery/ar.json';
export default async function WatchesPage(){const locale=await getLocale();return <Suspense fallback={<div className="skeleton-page" role="status" aria-label={(locale==='ar'?ar:en).loading}><Skeleton size="title"/><Skeleton/><Skeleton size="card"/></div>}><SearchView/></Suspense>;}
