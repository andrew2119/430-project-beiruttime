'use client';
import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { Button, ButtonLink, Card, Skeleton, State, formatDateTime } from '@beirut-time/ui/foundation';
import { PageHeader, PageFrame, PageBody } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { useAccessContext } from '@/shell/access-context';
import { useSession } from '@/features/identity/session';
import { money } from '@/features/order-timeline/money';
import { usePageRead } from '@/lib/page-speed/read';
import { myJobsRead, myJobRead, myStepsRead, type MyJob, type MyHistory, type MySteps } from './read';
import SignedOut from './signed-out';
import { copyFor, jobKind, isAccessDenied } from './words';
import { retryFailed } from '@/lib/retry';

const CARE = ['service_job', 'customization_job'];
// The order records worth showing a customer, each with its own words.
const ORDER_STEPS = {
  allocate: 'stepAgreed', 'allocate-job': 'stepAgreed', 'payment-notified': 'stepNotified', 'payment-attempt': 'stepAttempt',
  'payment-confirmed': 'stepPaid', 'pre-release-intake': 'stepReceived', 'expiry-release': 'stepReleased',
} as const;
const SHOP_STEPS = {
  progress: 'shopProgress', material_change: 'shopChange', loss: 'shopLoss', damage: 'shopDamage',
  waiting_parts: 'waiting_parts', waiting_customer: 'shopWaiting', declined_return: 'shopReturn',
} as const;

/** One timeline from both services, oldest first. */
export function jobSteps(history: MyHistory['history'], steps: MySteps['items']) {
  return [
    ...history.flatMap(row => row.action in ORDER_STEPS ? [{ word: ORDER_STEPS[row.action as keyof typeof ORDER_STEPS], at: row.occurred_at }] : []),
    ...steps.flatMap(row => row.kind in SHOP_STEPS ? [{ word: SHOP_STEPS[row.kind as keyof typeof SHOP_STEPS], at: row.noted_at }] : []),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

const UNPAID = ['awaiting_notification', 'awaiting_payment', 'payment_unknown'];

/** What the job waits for and who acts next, or null while that cannot be told. `overdue` is the payment time having passed. */
export function nextStep(state: string, paused: boolean, received: boolean | null, last?: string, overdue = false) {
  if (state === 'expired_fenced') return 'nextPaymentReview' as const;
  if (state === 'expired_released') return 'nextExpired' as const;
  if (paused) return 'nextPaused' as const;
  // Past the payment time no payment is asked for, whether or not the order has been released yet.
  if (overdue && UNPAID.includes(state)) return state === 'payment_unknown' ? 'nextPaymentReview' as const : 'nextLapsed' as const;
  if (state === 'awaiting_notification') return 'nextNotice' as const;
  if (state === 'awaiting_payment') return 'nextPay' as const;
  if (state === 'payment_unknown') return 'nextChecking' as const;
  if (state !== 'paid_held' || received === null) return null;
  if (!received) return 'nextBring' as const;
  return last === 'waiting_parts' ? 'nextWaitingParts' as const : last === 'waiting_customer' ? 'nextWaitingCustomer' as const : 'nextWork' as const;
}

export default function MyCareJobs() {
  const locale = useLocale(); const t = copyFor(locale);
  const session = useSession(), access = useAccessContext();
  // Two addresses show this page; signing in comes back to the one that was open.
  const path = usePathname()?.replace(/^\/(en|ar)(?=\/)/, '') || '/care/jobs';
  return <PageFrame><PageHeader title={t.mineTitle} notice={session ? <p>{t.mineNotice}</p> : undefined}/><PageBody>
    {!session || !access.fingerprint ? <SignedOut next={path} body={t.mineGuest}/>
      : <Jobs key={access.fingerprint} fingerprint={access.fingerprint}/>}
  </PageBody></PageFrame>;
}

function Jobs({ fingerprint }: { fingerprint: string }) {
  const locale = useLocale(); const t = copyFor(locale);
  const page = usePageRead(myJobsRead(fingerprint));
  if (isAccessDenied(page.error)) return <State kind="error" title={t.mineTitle} body={t.mineDenied}/>;
  if (page.isPending && !page.data) return <State kind="loading" title={t.mineTitle} body={t.jobsLoading}/>;
  if (page.isError || !page.data) return <State kind="error" title={t.mineTitle} body={t.jobsUnavailable}><Button raised onClick={() => void page.refetch()}>{t.retry}</Button></State>;
  const jobs = page.data.items.filter(order => CARE.includes(order.order_kind));
  const quotes = <ButtonLink raised href={`/${locale}/repair-quotes`}>{t.myQuotes}</ButtonLink>;
  if (!jobs.length) return <State title={t.mineEmpty} body={t.mineEmptyBody}>{quotes}<ButtonLink raised href={`/${locale}/services`}>{t.findShop}</ButtonLink></State>;
  return <section aria-label={t.mineTitle} className="bt-work-jobs"><p>{quotes}</p><ul>
    {jobs.map(job => <li key={job.id}><MyJobCard fingerprint={fingerprint} job={job}/></li>)}
  </ul></section>;
}

/** Whether a time has passed, turning true on the page as it passes. */
function usePassed(at: string | null | undefined) {
  const time = at ? Date.parse(at) : Number.NaN;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (Number.isNaN(time)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, Math.min(time - Date.now(), 2147483647)));
    return () => clearTimeout(timer);
  }, [time]);
  return time <= now;
}

export function MyJobCard({ fingerprint, job }: { fingerprint: string; job: MyJob }) {
  const locale = useLocale(); const t = copyFor(locale);
  const detail = usePageRead(myJobRead(fingerprint, job.id));
  const shop = usePageRead(myStepsRead(fingerprint, job.id));
  const failed = detail.isError || shop.isError;
  const timeline = !failed && detail.data && shop.data ? jobSteps(detail.data.history, shop.data.items) : null;
  // The newest order state wins over the list it was opened from.
  const state = detail.data?.order.state ?? job.state;
  const received = timeline ? timeline.some(step => step.word === 'stepReceived') : null;
  const overdue = usePassed(detail.data ? detail.data.order.deadline : job.deadline);
  // A buyer who withdrew consent is told so; an expired order keeps its own words.
  const consentHold = (detail.data?.order.hold_kind ?? job.hold_kind) === 'consent_withdrawn' && !state.startsWith('expired_');
  const next = consentHold ? 'nextPausedConsent' as const : nextStep(state, shop.data?.paused === true, received, shop.data?.items.at(-1)?.kind, overdue);
  return <Card>
    <h2 className="bt-heading">{t[jobKind(job.order_kind)]}</h2>
    <p className="bt-text">{t.price}: <bdi>{money(job.total_minor, locale)}</bdi></p>
    {next && <p className="bt-text bt-work-next"><strong>{t[next]}</strong></p>}
    {(next === 'nextPay' || next === 'nextChecking' || next === 'nextPaymentReview' && state === 'payment_unknown')
      && <ButtonLink raised href={`/checkout/${encodeURIComponent(job.id)}`}>{next === 'nextPay' ? t.pay : t.seePayment}</ButtonLink>}
    {failed ? <State kind="error" title={t.stepsTitle} body={t.stepsUnavailable} headingLevel={3}><Button raised onClick={() => void retryFailed(detail, shop)}>{t.retry}</Button></State>
      : !timeline ? <Skeleton/>
      : <ol aria-label={t.stepsTitle} className="bt-work-steps bt-text">
        {timeline.map((step, index) => <li key={index}><span>{t[step.word]}</span> <time dateTime={step.at}>{formatDateTime(step.at, locale)}</time></li>)}
      </ol>}
  </Card>;
}
