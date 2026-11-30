import { Suspense } from 'react';
import type { Metadata } from 'next';
import { Skeleton } from '@beirut-time/ui/foundation';
import { getLocale } from '@/shell/locale';
import QualityDesk from '@/features/authorized-work/quality-desk';

export async function generateMetadata(): Promise<Metadata> {
  return {title:{absolute:(await getLocale()) === 'ar' ? 'الجودة والملاءمة · بيروت تايم' : 'Quality and fit · Beirut Time'},robots:{index:false,follow:false}};
}
// The page reads which business and job a link names, so it renders inside a boundary.
export default function Page() { return <Suspense fallback={<Skeleton/>}><QualityDesk/></Suspense>; }
