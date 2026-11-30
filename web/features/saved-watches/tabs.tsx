'use client';
import { Bookmark, Search, Store } from 'lucide-react';
import { Segmented } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { copy } from './copy';

/** The three private lists a buyer keeps, as one row of page tabs. */
export function SavedTabs({value}:{value:'saved'|'saved-searches'|'following'}) {
  const locale=useLocale(),c=copy[locale];
  const items=[
    {id:'saved',label:c.watchesTab,icon:Bookmark},
    {id:'saved-searches',label:c.searchesTab,icon:Search},
    {id:'following',label:c.followingTab,icon:Store},
  ].map(({id,label,icon:Icon})=>({value:id,label,icon:<Icon/>,href:`/${locale}/${id}`}));
  return <Segmented label={c.sections} value={value} locale={locale==='ar'?'ar':'en'} options={items}/>;
}
