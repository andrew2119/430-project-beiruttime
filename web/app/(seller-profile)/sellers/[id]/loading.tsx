import { SellerFrame } from '@/features/seller-profile/frame';
import { copy } from '@/features/seller-profile/copy';
import { getLocale } from '@/shell/locale';

export default async function SellerLoading() {
  const t = copy[await getLocale()];
  return <SellerFrame label={t.loading} title={t.title}/>;
}
