import type { Metadata } from 'next';
import { getLocale } from '@/shell/locale';
import { ImageCreditsView } from '@/features/image-credits/view';
export default async function Page() {
  return <ImageCreditsView locale={await getLocale()}/>;
}
/** Names this page in the browser tab and history. */
export async function generateMetadata(): Promise<Metadata> {
  return { title: { absolute: (await getLocale()) === 'ar' ? 'حقوق الصور · بيروت تايم' : 'Image credits · Beirut Time' } };
}
