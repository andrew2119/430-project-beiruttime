import type { Metadata } from 'next';
import { getLocale } from '@/shell/locale';
import MyCareJobs from '@/features/authorized-work/mine';

export async function generateMetadata(): Promise<Metadata> {
  return {title:{absolute:(await getLocale()) === 'ar' ? 'أعمال العناية بساعاتي · بيروت تايم' : 'My care jobs · Beirut Time'},robots:{index:false,follow:false}};
}
export default function Page() { return <MyCareJobs/>; }
