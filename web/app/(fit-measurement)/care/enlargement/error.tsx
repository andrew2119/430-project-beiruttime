'use client';
import { Button, State } from '@beirut-time/ui/foundation';
import { PageFrame, PageHeader, PageBody } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { pageCopy } from '@/features/fit-measurement/copy';

export default function EnlargementError({reset}:{reset:()=>void}) {
  const t=pageCopy(useLocale(),true);
  return <PageFrame><PageHeader title={t.title} lead={t.intro}/><PageBody>
    <State kind="error" title={t.unavailableTitle} body={t.unavailable}>
      <Button raised onClick={reset}>{t.reload}</Button>
    </State>
  </PageBody></PageFrame>;
}
