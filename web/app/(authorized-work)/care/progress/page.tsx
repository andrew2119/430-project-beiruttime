import type { Metadata } from 'next';
import { getLocale } from '@/shell/locale';
import MyCareJobs from '@/features/authorized-work/mine';

export async function generateMetadata(): Promise<Metadata> {
  return {title:{absolute:(await getLocale()) === 'ar' ? 'سير العمل · بيروت تايم' : 'Work progress · Beirut Time'},robots:{index:false,follow:false}};
}
export default function Page() { return <MyCareJobs/>; }
