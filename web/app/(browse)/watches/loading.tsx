import { WatchesFrame } from '@/features/discovery/frames';
import { getLocale } from '@/shell/locale';
import en from '@/features/discovery/en.json';
import ar from '@/features/discovery/ar.json';

export default async function WatchesLoading() {
  return <WatchesFrame copy={(await getLocale()) === 'ar' ? ar : en}/>;
}
