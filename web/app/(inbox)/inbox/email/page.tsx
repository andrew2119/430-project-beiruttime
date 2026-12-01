import type { Metadata } from 'next';
import { EmailRecordsPage } from '@/features/inbox/email-records';
import { getLocale } from '@/shell/locale';
export async function generateMetadata(): Promise<Metadata> {
  return {title:{absolute:(await getLocale())==='ar'?'إشعارات البريد · بيروت تايم':'Email notices · Beirut Time'}};
}
export default function InboxEmailPage() {return <EmailRecordsPage/>;}
