import { SellerFrame } from '@/features/seller-profile/frame';
import { copy } from '@/features/seller-profile/copy';
import { getLocale } from '@/shell/locale';

export default async function SellerLoading() {
  return <SellerFrame label={copy[await getLocale()].loading}/>;
}
