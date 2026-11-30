'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button, ButtonLink, Card, RowSkeleton, State } from '@beirut-time/ui/foundation';
import { PageHeader, PageFrame, PageBody } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { refreshSession, signInHref, useSession, useSessionState } from '@/features/identity/session';
import { ApiError } from '@/lib/api/client';
import { usePageRead } from '@/lib/page-speed/read';
import BusinessSelect from '../authorized-work/business-select';
import { scopedHref } from '../listing-editor/api';
import { copy as listingCopy } from '../listing-editor/copy';
import { copy } from './copy';
import { retainLocaleNavigation } from './locale';
import { ownListingsRead } from './read';
import './styles.css';

export default function LifecyclePage() {
  const session = useSession(), sessionState = useSessionState(), locale = useLocale(), t = copy[locale], router = useRouter();
  useEffect(() => retainLocaleNavigation(document, window, () => router.refresh()), [router]);
  return <PageFrame><PageHeader title={t.title}/><PageBody>{session
    ? <Seller key={session.access_fingerprint} fingerprint={session.access_fingerprint}
        organizations={(session.principal.organization_grants ?? []).filter(grant => grant.permissions.includes('business.stock.write')).map(grant => grant.organization_id)}/>
    : sessionState === 'restoring'
      ? <State kind="loading" title={t.title} body={t.sessionLoading}/>
      : sessionState === 'unavailable'
        ? <State kind="error" title={t.title} body={t.sessionUnavailable}>
          <Button raised onClick={() => void refreshSession().catch(() => {})}>{t.sessionRetry}</Button>
        </State>
        : <State kind="empty" title={t.title} body={t.signIn}>
          <ButtonLink raised href={signInHref(`/seller/lifecycle${typeof window === 'undefined' ? '' : window.location.search}`, locale)}>{t.signInAction}</ButtonLink>
        </State>}</PageBody></PageFrame>;
}

/** Whose listings are shown: the seller's own, or one of the businesses they list for. */
function Seller({ fingerprint, organizations }: { fingerprint: string; organizations: string[] }) {
  const t = copy[useLocale()];
  const [business, setBusiness] = useState(() => typeof window === 'undefined' ? '' : new URLSearchParams(window.location.search).get('organization_id') ?? '');
  // With several businesses one must be named; with one or none the service settles it.
  const selected = organizations.includes(business) ? business : organizations.length > 1 ? organizations[0] : '';
  return <>
    <p className="bt-text">{t.about}</p>
    <p className="bt-text">{t.coming}</p>
    <p className="bt-text">{t.renewal}</p>
    <BusinessSelect id="lifecycle-business" organizations={organizations} value={selected} onValueChange={setBusiness}/>
    <OwnListings key={selected} fingerprint={fingerprint} organization={selected}/>
  </>;
}

export function OwnListings({ fingerprint, organization }: { fingerprint: string; organization: string }) {
  const locale = useLocale(), t = copy[locale], statuses = listingCopy(locale);
  // The cursors walked so far; the last one names the page on screen.
  const [trail, setTrail] = useState<string[]>([]);
  const listings = usePageRead(ownListingsRead(fingerprint, organization, trail[trail.length - 1] ?? ''), { keep: true });
  const page = listings.data;
  if (listings.error instanceof ApiError && listings.error.status === 403) {
    return organization
      ? <State kind="error" title={t.businessDenied}/>
      : <State kind="empty" title={t.needsApproval}><ButtonLink raised href={`/${locale}/seller/verification`}>{t.verification}</ButtonLink></State>;
  }
  if (listings.error) return <State kind="error" title={t.failed}><Button raised onClick={() => void listings.refetch()}>{t.reload}</Button></State>;
  if (!page) return <Card><div role="status" aria-label={t.reading}><RowSkeleton/><RowSkeleton/><RowSkeleton/></div></Card>;
  if (!page.items.length && !trail.length) {
    return <State kind="empty" title={t.empty} body={t.emptyBody}>
      <ButtonLink raised href={scopedHref(`/${locale}/seller/listings`, organization || null)}>{t.myListings}</ButtonLink>
    </State>;
  }
  const next = page.next_cursor;
  return <Card>
    <ul className="l12-list">{page.items.map(row => {
      const name = `${row.facts.brand} ${row.facts.model}`.trim() || t.untitled;
      return <li key={row.id}>
        <div className="l12-name"><strong><bdi>{name}</bdi></strong>
          <span>{statuses[row.status]}{row.is_demo ? ` · ${t.sample}` : ''}</span></div>
        <div className="l12-actions">
          <ButtonLink raised variant="outline" aria-label={`${t.edit}: ${name}`}
            href={scopedHref(`/${locale}/seller/listings/${row.id}`, organization || null)}>{t.edit}</ButtonLink>
          {row.status === 'published' && <ButtonLink raised variant="outline" aria-label={`${t.withdraw}: ${name}`}
            href={scopedHref(`/${locale}/seller/withdrawals?listing=${row.id}`, organization || null)}>{t.withdraw}</ButtonLink>}
        </div>
      </li>;
    })}</ul>
    {(trail.length > 0 || next) && <nav className="l12-actions" aria-label={t.pages}>
      <Button raised variant="outline" disabled={!trail.length} onClick={() => setTrail(trail.slice(0, -1))}>{t.previous}</Button>
      <Button raised variant="outline" disabled={!next || listings.isPlaceholderData} onClick={() => { if (next) setTrail([...trail, next]); }}>{t.next}</Button>
    </nav>}
  </Card>;
}
