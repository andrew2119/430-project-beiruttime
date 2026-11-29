import { WatchFrame } from '@/features/discovery/frames';
import { getLocale } from '@/shell/locale';
import en from '@/features/discovery/en.json';
import ar from '@/features/discovery/ar.json';

export default async function WatchLoading() {
  return <WatchFrame label={((await getLocale()) === 'ar' ? ar : en).loading}/>;
}
