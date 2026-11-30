'use client';
import { Badge, Button, Card, CardHead, Facts, Skeleton, State, formatDateTime } from '@beirut-time/ui/foundation';
import { Notice } from '@beirut-time/ui';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { SAMPLE_ISSUER_ID, type PassportState } from '../../../packages/contracts-trust/passports/v1';
import en from './en.json';
import ar from './ar.json';

/** Composition supplies a verified public answer; language never initiates a read. */
export function PassportView({answer,retry}:{answer:PassportState;retry:()=>void}) {
  const locale = useLocale(), copy = locale === 'ar' ? ar : en;
  const sample = answer.state === 'verified' && answer.document.summary.issuer_id === SAMPLE_ISSUER_ID;
  return <PageFrame><PageHeader title={copy.title} lead={copy.boundary}/><PageBody>
    {answer.state === 'verified' ? <section aria-label={copy.summary}><Card className="passport-summary">
      <CardHead title={copy.summary} headingLevel={2} description={copy.historical}
        status={sample ? <Badge tone="warning">{copy.sample}</Badge> : undefined}/>
      {sample && <Notice><p>{copy.sampleNote}</p></Notice>}
      <Facts items={[
        {label: copy.issuer, value: <bdi>{answer.document.summary.issuer_id}</bdi>},
        {label: copy.date, value: <time dateTime={answer.document.summary.inspected_at}>{formatDateTime(answer.document.summary.inspected_at,locale)}</time>},
        {label: copy.scope, value: copy.inspection},
        {label: copy.reference, value: <bdi>{answer.document.summary.watch_reference}</bdi>},
      ]}/>
      <p className="passport-quiet">{copy.privacy}</p>
    </Card></section> : answer.state === 'loading' ? <div role="status" aria-label={copy.loading} aria-busy="true"><Skeleton/><Skeleton/></div> :
      <State kind={answer.state === 'invalid' || answer.state === 'unavailable' ? 'error' : 'empty'} title={copy[answer.state]} body={copy[`${answer.state}Body`]}>
        {answer.operation_id && <p>{copy.operation} <bdi>{answer.operation_id}</bdi></p>}
        <Button raised type="button" onClick={retry}>{copy.retry}</Button>
      </State>}
  </PageBody></PageFrame>;
}
