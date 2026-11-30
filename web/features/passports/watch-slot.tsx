'use client';
import { Badge, Button, ButtonLink, Card, CardHead, formatDateTime } from '@beirut-time/ui/foundation';
import { usePageRead } from '@/lib/page-speed/read';
import type { SlotContext } from '../../registry-types';
import { watchPassportRead, type WatchPassport } from './watch-reads';
import en from './en.json';
import ar from './ar.json';

/** The watch page's passport block. `undefined` means the answer is not in yet; null means none is recorded. */
export function WatchPassportBlock({passport, failed, locale, retry}: {passport: WatchPassport | null | undefined; failed: boolean; locale: 'en' | 'ar'; retry: () => void}) {
  const copy = locale === 'ar' ? ar : en;
  if (passport === undefined && !failed) return null;
  return <Card as="section" className="passport-watch">
    <CardHead title={copy.watchTitle} headingLevel={2}
      status={passport?.sample ? <Badge tone="warning">{copy.sample}</Badge> : undefined}/>
    {passport ? <>
      <p className="passport-quiet">{copy.inspectedOn} <time dateTime={passport.inspected_at}>{formatDateTime(passport.inspected_at, locale)}</time></p>
      <p className="passport-quiet">{passport.sample ? copy.sampleNote : copy.boundary}</p>
      <ButtonLink raised variant="outline" href={`/${locale}/passports/${passport.passport_id}`}>{copy.open}</ButtonLink>
    </> : failed ? <>
      <p className="passport-quiet">{copy.statusUnknown}</p>
      <Button raised type="button" variant="outline" onClick={retry}>{copy.retry}</Button>
    </> : <p className="passport-quiet">{copy.noPassport}</p>}
  </Card>;
}

export default function WatchPassportSlot({locale, resourceId}: SlotContext) {
  const query = usePageRead(resourceId ? watchPassportRead(resourceId) : null);
  return <WatchPassportBlock passport={query.data} failed={query.isError} locale={locale} retry={() => { void query.refetch(); }}/>;
}
