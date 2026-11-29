import type { Metadata } from 'next';
import { getLocale } from '@/shell/locale';
import AuctionExceptions from '@/features/auction-exceptions/view';

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: { absolute: (await getLocale()) === 'ar' ? 'استثناءات المزاد · بيروت تايم' : 'Auction exceptions · Beirut Time' },
    robots: { index: false, follow: false },
  };
}

export default function AuctionExceptionsPage() {
  return <AuctionExceptions/>;
}
