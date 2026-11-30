import type { Metadata } from 'next';
import DisputesScreen from '@/features/disputes/screen';
import { getLocale } from '@/shell/locale';

export async function generateMetadata(): Promise<Metadata> {
  const title = (await getLocale()) === 'ar' ? 'نزاعات السوق · بيروت تايم' : 'Marketplace disputes · Beirut Time';
  return { title: { absolute: title }, robots: { index: false, follow: false } };
}

export default function DisputesPage() { return <DisputesScreen/>; }
