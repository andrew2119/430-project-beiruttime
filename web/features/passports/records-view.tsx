'use client';
import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Badge, Button, ButtonLink, Card, CardHead, Notice, RowSkeleton, State, formatDateTime } from '@beirut-time/ui/foundation';
import { signInHref, useSession, useSessionState } from '@/features/identity/session';
import { scopedHref } from '@/features/listing-editor/api';
import { ApiError } from '@/lib/api/client';
import { usePageRead } from '@/lib/page-speed/read';
import { useAccessContext } from '@/shell/access-context';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { sellerRecordsRead, type SellerRecords } from './records';
import en from './en.json';
import ar from './ar.json';

type Locale = 'en' | 'ar';

export function RecordsList({records, locale, organization, retry}: {records: SellerRecords; locale: Locale; organization: string | null; retry: () => void}) {
  const copy = locale === 'ar' ? ar : en;
  if (!records.listings.length) return <State title={copy.noListings} body={copy.noListingsBody}>
    <ButtonLink raised href={scopedHref(`/${locale}/seller/listings`, organization)}>{copy.openListings}</ButtonLink>
  </State>;
  return <>
    {records.passports === null && <div role="status" className="passport-notice">
      <Notice><p><strong>{copy.statusUnknown}</strong></p><p>{copy.statusUnknownBody}</p></Notice>
      <Button raised type="button" variant="outline" onClick={retry}>{copy.retry}</Button>
    </div>}
    <ul className="passport-records">
      {records.listings.map(listing => {
        const passport = records.passports?.find(item => item.watch_id === listing.id);
        const name = [listing.facts.brand, listing.facts.model].filter(Boolean).join(' ') || copy.untitled;
        return <li key={listing.id}><Card className="passport-record">
          <CardHead title={<bdi>{name}</bdi>} headingLevel={2}
            description={listing.facts.reference ? <>{copy.modelReference} <bdi>{listing.facts.reference}</bdi></> : undefined}
            status={passport?.sample ? <Badge tone="warning">{copy.sample}</Badge> : undefined}/>
          {passport ? <>
            <p className="passport-quiet">{copy.inspectedOn} <time dateTime={passport.inspected_at}>{formatDateTime(passport.inspected_at, locale)}</time></p>
            {passport.sample && <p className="passport-quiet">{copy.sampleNote}</p>}
            <ButtonLink raised variant="outline" href={`/${locale}/passports/${passport.passport_id}`}>{copy.open}</ButtonLink>
          </> : records.passports && <p><strong>{copy.noPassport}</strong></p>}
        </Card></li>;
      })}
    </ul>
  </>;
}

function Records({access, organization}: {access: string | null; organization: string | null}) {
  const locale = useLocale() as Locale, copy = locale === 'ar' ? ar : en;
  const session = useSessionState();
  const [cursor, setCursor] = useState('');
  const query = usePageRead(session === 'authenticated' && access ? sellerRecordsRead(access, organization ?? '', cursor) : null);
  const signIn = <State kind="locked" title={copy.signedOut} body={copy.signedOutBody}>
    <ButtonLink raised href={signInHref(scopedHref('/seller/records', organization), locale)}>{copy.signIn}</ButtonLink>
  </State>;
  const retry = () => { void query.refetch(); };
  const status = query.error instanceof ApiError ? query.error.status : 0;
  if (session === 'signed-out' || status === 401) return signIn;
  if (status === 403) return <State kind="locked" title={copy.recordsDenied} body={copy.recordsDeniedBody}/>;
  if (session === 'unavailable' || (query.isError && !query.data)) return <State kind="error" title={copy.recordsError} body={copy.recordsErrorBody}>
    <Button raised type="button" onClick={session === 'unavailable' ? () => window.location.reload() : retry}>{copy.retry}</Button>
  </State>;
  if (!query.data) return <div role="status" aria-label={copy.recordsLoading} aria-busy="true"><RowSkeleton/><RowSkeleton/><RowSkeleton/></div>;
  return <section aria-label={copy.recordsTitle} className="passport-page">
    {/* After a failed refresh an older answer must not say a watch has no passport. */}
    <RecordsList records={query.isError ? {...query.data, passports: null} : query.data} locale={locale} organization={organization} retry={retry}/>
    {(cursor || query.data.next) && <div className="passport-paging">
      {cursor && <Button raised type="button" variant="outline" onClick={() => setCursor('')}>{copy.newest}</Button>}
      {query.data.next && <Button raised type="button" variant="outline" onClick={() => setCursor(query.data!.next!)}>{copy.older}</Button>}
    </div>}
  </section>;
}

export function SellerPassportsView() {
  const locale = useLocale(), copy = locale === 'ar' ? ar : en;
  const access = useAccessContext(), organization = useSearchParams().get('organization_id');
  useSession();
  return <PageFrame><PageHeader title={copy.recordsTitle} lead={copy.recordsLead}/><PageBody>
    <Records key={`${access.fingerprint}:${organization}`} access={access.fingerprint ?? null} organization={organization}/>
  </PageBody></PageFrame>;
}
