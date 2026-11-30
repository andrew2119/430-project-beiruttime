import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { getLocale } from '@/shell/locale';

/** Names this page in the browser tab and history; the page itself waits for its rebuild. */
export async function generateMetadata(): Promise<Metadata> {
  return { title: { absolute: (await getLocale()) === 'ar' ? 'إلغاء حجز · بيروت تايم' : 'Cancel a reservation · Beirut Time' } };
}
export default function TitleLayout({ children }: { children: ReactNode }) { return children; }
