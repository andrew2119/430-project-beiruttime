import type { Metadata } from 'next';
import { emailCopy } from '@/features/inbox/email-copy';
import { EmailRecordsPage } from '@/features/inbox/email-records';
import { getLocale } from '@/shell/locale';
export async function generateMetadata(): Promise<Metadata> {
  const locale=await getLocale();
  return {title:{absolute:`${emailCopy[locale].title} · ${locale==='ar'?'بيروت تايم':'Beirut Time'}`}};
}
export default function InboxEmailPage() {return <EmailRecordsPage/>;}
