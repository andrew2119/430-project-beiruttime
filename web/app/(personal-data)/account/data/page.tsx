import type { Metadata } from 'next';
import { getLocale } from '@/shell/locale';
import PersonalDataView from '@/features/personal-data/view';

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: {absolute: (await getLocale()) === 'ar' ? 'بياناتك · بيروت تايم' : 'Your data · Beirut Time'},
    robots: {index: false, follow: false},
  };
}

export default function PersonalDataPage() {
  return <PersonalDataView/>;
}
