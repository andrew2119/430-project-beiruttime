import type { Metadata } from 'next';
import { getLocale } from '@/shell/locale';
import WorkspaceEntry from '@/features/sale-workspace/view';

export async function generateMetadata(): Promise<Metadata> {
  return {title: {absolute: (await getLocale()) === 'ar' ? 'مساحة المبيعات · بيروت تايم' : 'Sales workspace · Beirut Time'}, robots: {index: false, follow: false}};
}

export default function Page() {
  return <WorkspaceEntry/>;
}
