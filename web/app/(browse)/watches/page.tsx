import { Suspense } from 'react';
import SearchView from '@/features/discovery/search-view';
import { WatchesFrame } from '@/features/discovery/frames';
import { getLocale } from '@/shell/locale';
import en from '@/features/discovery/en.json';
import ar from '@/features/discovery/ar.json';
export async function generateMetadata() { return {title:{absolute:(await getLocale()) === 'ar' ? 'الساعات · بيروت تايم' : 'Watches · Beirut Time'}}; }
export default async function WatchesPage(){const locale=await getLocale();return <Suspense fallback={<WatchesFrame copy={locale==='ar'?ar:en}/>}><SearchView/></Suspense>;}
