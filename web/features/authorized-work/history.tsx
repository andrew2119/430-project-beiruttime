'use client';
import { useEffect, useRef, useState } from 'react';
import { Button, Card, State, formatNumber, formatDateTime } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { usePageRead } from '@/lib/page-speed/read';
import { historyRead, type History } from './read';
import { copyFor, isAccessDenied } from './words';

/** The work recorded on one job, fifty entries at a time, oldest first. */
export default function HistoryList({ data, offset, onOffset }: { data: History; offset: number; onOffset: (offset: number) => void }) {
  const locale = useLocale(); const t = copyFor(locale);
  return <section aria-label={t.history} className="bt-work-history">
    <h2 className="bt-heading">{t.history} · {formatNumber(data.total, locale)}</h2>
    {data.items.length === 0 && <State title={t.history} body={t.historyEmpty} headingLevel={3}/>}
    {data.items.map(row => <Card key={row.operation_id}><p className="bt-text">{String(t[row.kind as keyof typeof t] ?? t.note)}</p><p className="bt-text"><bdi>{row.note}</bdi></p><p className="bt-text"><bdi>{row.next_action}</bdi></p><p className="bt-text"><time dateTime={row.observed_at}>{formatDateTime(row.observed_at, locale)}</time></p></Card>)}
    {(offset > 0 || data.next_offset !== null) && <div className="bt-work-pages">
      <Button raised variant="outline" disabled={offset === 0} onClick={() => onOffset(Math.max(0, offset - 50))}>{t.previous}</Button>
      <Button raised variant="outline" disabled={data.next_offset === null} onClick={() => onOffset(data.next_offset ?? offset)}>{t.next}</Button>
    </div>}
  </section>;
}

/** The same record read on its own, again whenever the job's standing shows that more was recorded. */
export function JobHistory({ fingerprint, organization, job, revision }: {
  fingerprint: string; organization: string; job: string; revision: number | undefined }) {
  const locale = useLocale(); const t = copyFor(locale);
  const [offset, setOffset] = useState(0);
  const history = usePageRead(historyRead(fingerprint, organization, job, offset));
  const { refetch } = history;
  const seen = useRef(revision);
  useEffect(() => {
    if (seen.current !== undefined && revision !== seen.current) void refetch();
    seen.current = revision;
  }, [revision, refetch]);
  // A refusal wins over anything already loaded; the quality check beside it says why.
  if (isAccessDenied(history.error)) return null;
  return <>
    {history.data && <HistoryList data={history.data} offset={offset} onOffset={setOffset}/>}
    {history.isError && <State title={t.history} body={t.unavailable} kind="error"><Button raised onClick={() => void refetch()}>{t.retry}</Button></State>}
  </>;
}
