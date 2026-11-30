'use client';
import { Bookmark, Search, Store } from 'lucide-react';
import { Segmented } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { copy } from './copy';

/** The three private lists a buyer keeps, as one row of page tabs. */
export function SavedTabs({value}:{value:'saved'|'saved-searches'|'following'}) {
  const locale=useLocale(),c=copy[locale];
  const items=[
    {value:'saved',label:c.watchesTab,icon:<Bookmark/>},
    {value:'saved-searches',label:c.searchesTab,icon:<Search/>},
    {value:'following',label:c.followingTab,icon:<Store/>},
  ].map(item=>({...item,href:`/${locale}/${item.value}`}));
  return <Segmented label={c.sections} value={value} locale={locale==='ar'?'ar':'en'} options={items}/>;
}
