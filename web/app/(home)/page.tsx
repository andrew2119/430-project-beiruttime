import { redirect } from 'next/navigation';
import { getLocale } from '@/shell/locale';
/** The front of the marketplace is Watches; the bare address leads there in the reader's language. */
export default async function Home() { redirect(`/${await getLocale()}/watches`); }
export async function generateMetadata() { return {title:{absolute:(await getLocale()) === 'ar' ? 'الساعات · بيروت تايم' : 'Watches · Beirut Time'}}; }
