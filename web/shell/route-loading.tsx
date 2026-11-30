import { getLocale } from '@/shell/locale';
import { messages } from '@/lib/i18n';
import { PageLoading, type PageShape } from '@/shell/foundation/page';

/** A route's loading frame: the shared page shape in the reader's language, shown while the page's first answer is on its way. */
export async function RouteLoading({shape}: {shape?:PageShape}) {
  return <PageLoading shape={shape} label={messages(await getLocale()).loading}/>;
}
