import type { Metadata } from 'next';
import { getLocale } from '@/shell/locale';
import ImageCredits from '@/features/image-credits/view';

export async function generateMetadata():Promise<Metadata> {
  return {title:{absolute:(await getLocale()) === 'ar' ? 'حقوق الصور · بيروت تايم' : 'Image credits · Beirut Time'}};
}
export default function ImageCreditsPage() {
  return <ImageCredits/>;
}
