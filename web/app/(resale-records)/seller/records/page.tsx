import { getLocale } from '@/shell/locale';
import { SellerPassportsView } from '@/features/passports/records-view';

export async function generateMetadata() {
  const locale = await getLocale();
  return {title:{absolute:locale === 'ar' ? 'جوازات الساعات · بيروت تايم' : 'Watch passports · Beirut Time'}};
}

export default function Page() {
  return <SellerPassportsView/>;
}
