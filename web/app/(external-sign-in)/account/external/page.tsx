import type { Metadata } from 'next';
import { getLocale } from '@/shell/locale';
import ExternalSignInNotice from '@/features/external-sign-in/notice';

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: {absolute: (await getLocale()) === 'ar' ? 'تسجيل الدخول بحساب آخر · بيروت تايم' : 'Sign in with another account · Beirut Time'},
    robots: {index: false, follow: false},
  };
}

export default function ExternalAccountPage() {
  return <ExternalSignInNotice/>;
}
