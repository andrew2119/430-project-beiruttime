import { Suspense } from 'react';
import type { Metadata } from 'next';
import { Skeleton } from '@beirut-time/ui/foundation';
import { getLocale } from '@/shell/locale';
import AuthorizedWork from '@/features/authorized-work/view';

export async function generateMetadata(): Promise<Metadata> {
  return {title:{absolute:(await getLocale()) === 'ar' ? 'العمل المصرح به · بيروت تايم' : 'Authorized work · Beirut Time'},robots:{index:false,follow:false}};
}
// The page reads which business and job a link names, so it renders inside a boundary.
export default function Page() { return <Suspense fallback={<Skeleton/>}><AuthorizedWork/></Suspense>; }
