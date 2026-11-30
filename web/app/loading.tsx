import { messages } from '@/lib/i18n';
import { getLocale } from '@/shell/locale';
import { PageLoading } from '@/shell/foundation/page';

export default async function Loading() {
  const {loading} = messages(await getLocale());
  return <PageLoading label={loading} title={loading}/>;
}
