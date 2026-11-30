'use client';
import { ButtonLink, State } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';

/* What the outside account address says while no outside sign-in provider is connected. */
const COPY = {
  en: {title:'Sign in with another account', lead:'An outside account cannot be used to sign in yet.', heading:'Use your email and password',
    body:'This demo is not connected to an outside sign-in provider. Sign in with your email, or create a free account.', open:'Sign in with email'},
  ar: {title:'تسجيل الدخول بحساب آخر', lead:'لا يمكن بعد تسجيل الدخول بحساب خارجي.', heading:'استخدم بريدك الإلكتروني وكلمة المرور',
    body:'هذا العرض التجريبي غير متصل بمزوّد خارجي لتسجيل الدخول. سجّل الدخول ببريدك الإلكتروني، أو أنشئ حساباً مجانياً.', open:'تسجيل الدخول بالبريد الإلكتروني'},
} as const;

export default function ExternalSignInNotice() {
  const locale = useLocale(), t = COPY[locale];
  return <PageFrame><PageHeader title={t.title} lead={t.lead}/><PageBody>
    <State title={t.heading} body={t.body}><ButtonLink raised href={`/${locale}/account`}>{t.open}</ButtonLink></State>
  </PageBody></PageFrame>;
}
