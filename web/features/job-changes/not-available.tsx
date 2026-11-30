'use client';
import { ButtonLink, State } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { signInHref, useSessionState } from '@/features/identity/session';
import './styles.css';

export const words = {
  en: {
    title: 'Changes to a job', heading: 'Changing the scope of a job is not available yet',
    guest: 'Sign in as business staff to see your jobs on the Care jobs page.',
    staff: 'Business jobs and their progress are on the Care jobs page.',
    signIn: 'Sign in', jobs: 'Care jobs',
  },
  ar: {
    title: 'تغييرات على مهمة', heading: 'تغيير نطاق المهمة غير متاح بعد',
    guest: 'سجّل الدخول كموظف في المنشأة لترى مهامكم في صفحة أعمال العناية.',
    staff: 'مهام المنشأة وتقدّمها في صفحة أعمال العناية.',
    signIn: 'تسجيل الدخول', jobs: 'أعمال العناية',
  },
};

/** The route while the server part of job changes is not connected: it says so,
 * reads no record and leads to the jobs themselves. */
export default function JobChangesNotAvailable() {
  const locale = useLocale(), t = words[locale];
  const guest = useSessionState() === 'signed-out';
  return <PageFrame><PageHeader title={t.title}/><PageBody>
    <State title={t.heading} body={guest ? t.guest : t.staff}>
      <div className="jc-actions">
        {guest && <ButtonLink raised href={signInHref('/business/work', locale)}>{t.signIn}</ButtonLink>}
        <ButtonLink raised variant={guest ? 'outline' : undefined} href={`/${locale}/business/work`}>{t.jobs}</ButtonLink>
      </div>
    </State>
  </PageBody></PageFrame>;
}
