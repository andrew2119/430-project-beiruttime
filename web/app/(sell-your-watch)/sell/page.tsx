import type { Metadata } from 'next';
import { getLocale } from '@/shell/locale';
import SellYourWatch from '@/features/sell-your-watch/view';

export async function generateMetadata():Promise<Metadata> {
  return {title:{absolute:(await getLocale()) === 'ar' ? 'بِع ساعتك · بيروت تايم' : 'Sell your watch · Beirut Time'}};
}
export default function SellPage() {
  return <SellYourWatch/>;
}
