import type { Metadata } from 'next';
import { getLocale } from '@/shell/locale';
import SavedSearchView from '@/features/saved-searches/view';
export async function generateMetadata():Promise<Metadata> {
  return {title:{absolute:(await getLocale())==='ar'?'عمليات البحث المحفوظة · بيروت تايم':'Saved searches · Beirut Time'},robots:{index:false,follow:false}};
}
export default function Page() {return <SavedSearchView/>;}
