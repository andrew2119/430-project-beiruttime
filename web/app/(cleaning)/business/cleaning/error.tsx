'use client';
import { Button, State } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { businessCopy } from '@/features/cleaning/business-copy';

export default function CleaningRequestsError({reset}:{reset:()=>void}) {
  const t=businessCopy[useLocale()];
  return <PageFrame><PageHeader title={t.title}/><PageBody>
    <State kind="error" title={t.unavailableTitle} body={t.unavailableBody}>
      <Button raised onClick={reset}>{t.retry}</Button>
    </State>
  </PageBody></PageFrame>;
}
