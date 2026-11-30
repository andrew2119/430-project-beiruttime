import type { Metadata } from 'next';
import { CanonicalInboxPage } from '@/features/inbox/canonical';
import { getLocale } from '@/shell/locale';
import en from '@/features/inbox/en.json';
import ar from '@/features/inbox/ar.json';

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale();
  return {title: (locale === 'ar' ? ar : en).inboxTitle};
}

export default function InboxPage() {
  return <CanonicalInboxPage/>;
}
