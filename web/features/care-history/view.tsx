'use client';
import { Button, ButtonLink, Card, State, formatDateTime, formatMoney, formatNumber } from '@beirut-time/ui/foundation';
import { PageHeader, PageFrame, PageBody } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { useAccessContext } from '@/shell/access-context';
import { useSession } from '@/features/identity/session';
import SignedOut from '@/features/authorized-work/signed-out';
import { isAccessDenied } from '@/features/authorized-work/words';
import { usePageRead } from '@/lib/page-speed/read';
import { careHistoryRead, type FinishedJob } from './read';
import en from './en.json';
import ar from './ar.json';

const copyFor = (locale: 'en' | 'ar') => locale === 'ar' ? ar : en;

export default function CareHistory() {
  const locale = useLocale(); const t = copyFor(locale);
  const session = useSession(), access = useAccessContext();
  return <PageFrame><PageHeader title={t.title} notice={session ? <p>{t.notice}</p> : undefined}/><PageBody>
    {!session || !access.fingerprint ? <SignedOut next="/care/history" body={t.guest}/>
      : <History key={access.fingerprint} fingerprint={access.fingerprint}/>}
  </PageBody></PageFrame>;
}

function History({ fingerprint }: { fingerprint: string }) {
  const locale = useLocale(); const t = copyFor(locale);
  const page = usePageRead(careHistoryRead(fingerprint));
  if (isAccessDenied(page.error)) return <State kind="error" title={t.title} body={t.denied}/>;
  if (page.isPending && !page.data) return <State kind="loading" title={t.title} body={t.loading}/>;
  const retry = <Button raised onClick={() => void page.refetch()}>{t.retry}</Button>;
  if (page.isError || !page.data || (!page.data.jobs.length && page.data.incomplete)) return <State kind="error" title={t.title} body={t.unavailable}>{retry}</State>;
  const { jobs, incomplete } = page.data;
  const current = <ButtonLink raised href={`/${locale}/care/jobs`}>{t.seeJobs}</ButtonLink>;
  if (!jobs.length) return <State title={t.empty} body={t.emptyBody}>{current}<ButtonLink raised href={`/${locale}/services`}>{t.findShop}</ButtonLink></State>;
  return <section aria-label={t.title} className="bt-care-history">
    <p>{current}</p>
    {incomplete && <State kind="error" title={t.partialTitle} body={t.partial}>{retry}</State>}
    <ul className="bt-care-history-jobs">{jobs.map(job => <li key={job.id}><FinishedCard job={job} onRetry={() => void page.refetch()}/></li>)}</ul>
  </section>;
}

/** The warranty sentence with the agreed amount kept whole in either reading direction. */
function withPrice(sentence: string, price: string) {
  const [before, after = ''] = sentence.split('{price}');
  return <>{before}<bdi>{price}</bdi>{after}</>;
}

export function FinishedCard({ job, onRetry }: { job: FinishedJob; onRetry: () => void }) {
  const locale = useLocale(); const t = copyFor(locale);
  const { finished } = job;
  const agreement = typeof job.agreement === 'object' ? job.agreement : null;
  const shop = finished.business_name;
  return <Card>
    <h2 className="bt-heading">{job.kind === 'customization_job' ? t.personalJob : t.serviceJob}</h2>
    <dl className="bt-care-history-facts">
      <div><dt>{t.checked}</dt><dd><time dateTime={finished.checked_at}>{formatDateTime(finished.checked_at, locale)}</time></dd></div>
      <div><dt>{t.shop}</dt><dd><bdi>{shop ?? t.shopUnknown}</bdi></dd></div>
    </dl>
    {agreement && <><h3>{t.work}</h3><ul>{agreement.work.map((label, index) => <li key={index}><bdi>{label}</bdi></li>)}</ul></>}
    <h3>{t.parts}</h3>
    {finished.parts.length ? <ul>{finished.parts.map((part, index) => <li key={index}>
      <bdi>{part.reference}</bdi> <span>({t.quantity}: {formatNumber(part.quantity, locale)})</span> - <span>{t[part.disposition]}</span>
    </li>)}</ul> : <p className="bt-text">{t.noParts}</p>}
    <h3>{t.warranty}</h3>
    {agreement ? <>
      <p className="bt-text">{withPrice(shop ? t.givenBy.replace('{shop}', () => shop) : t.givenByShop, formatMoney(agreement.price.minor, agreement.price.currency, locale))}</p>
      <p className="bt-text bt-care-history-terms"><bdi>{agreement.terms}</bdi></p>
    </> : job.agreement === 'none' ? <p className="bt-text">{t.agreementNone}</p>
      : <State kind="error" title={t.agreementTitle} body={t.agreementUnavailable} headingLevel={3}><Button raised onClick={onRetry}>{t.retry}</Button></State>}
  </Card>;
}
