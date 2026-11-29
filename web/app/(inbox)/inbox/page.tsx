import type { Metadata } from 'next';
import { CanonicalInboxPage } from '@/features/inbox/canonical';
import { getLocale } from '@/shell/locale';
export async function generateMetadata(): Promise<Metadata> {
  return {title:{absolute:(await getLocale())==='ar'?'الصندوق الخاص · بيروت تايم':'Private inbox · Beirut Time'}};
}
export default function InboxPage() {return <CanonicalInboxPage/>;}
