import { getLocale } from '@/shell/locale';
import { messages } from '@/lib/i18n';
import { PageLoading } from '@/shell/foundation/page';
export default async function Loading() { return <PageLoading label={messages(await getLocale()).loading} />; }
