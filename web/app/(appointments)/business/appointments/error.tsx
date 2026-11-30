'use client';
import { Button, State } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import en from '@/features/appointments/en.json';
import ar from '@/features/appointments/ar.json';

export default function VisitsError({reset}:{reset:()=>void}) {
  const t=useLocale()==='ar'?ar:en;
  return <PageFrame><PageHeader title={t.businessTitle}/><PageBody>
    <State kind="error" title={t.unavailableTitle} body={t.unavailableBody}>
      <Button raised onClick={reset}>{t.retry}</Button>
    </State>
  </PageBody></PageFrame>;
}
