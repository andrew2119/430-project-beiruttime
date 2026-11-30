'use client';
import { useEffect, useRef, useState } from 'react';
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
import type { Listing } from '@contracts/contracts-catalog/listings/v1';
import { copy } from './copy';
import { retainLocaleNavigation } from './locale';
import { changeListing, ownListingsRead, type Change } from './read';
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
    <p className="bt-text">{t.renewal}</p>
    <BusinessSelect id="lifecycle-business" organizations={organizations} value={selected} onValueChange={setBusiness}/>
    <OwnListings key={selected} fingerprint={fingerprint} organization={selected}/>
  </>;
}

/** The one change each state offers beside editing and withdrawing. */
const offered: Partial<Record<Listing['status'], Change>> = { published: 'pause', paused: 'resume', withdrawn: 'relist' };

function refusal(error: unknown, t: (typeof copy)['en' | 'ar']) {
  const code = error instanceof ApiError ? error.code : '';
  if (code === 'listing_committed') return t.committed;
  if (code === 'stale_revision' || code === 'listing_not_available') return t.changedElsewhere;
  if (code === 'listing_moderated') return t.moderated;
  return t.unconfirmed;
}

export function OwnListings({ fingerprint, organization }: { fingerprint: string; organization: string }) {
  const locale = useLocale(), t = copy[locale], statuses = listingCopy(locale);
  // The cursors walked so far; the last one names the page on screen.
  const [trail, setTrail] = useState<string[]>([]);
  const listings = usePageRead(ownListingsRead(fingerprint, organization, trail[trail.length - 1] ?? ''), { keep: true });
  const page = listings.data;
  // A key stays with its listing, change and revision until that change is confirmed or refused for good.
  const operations = useRef(new Map<string, string>()), flight = useRef(false);
  const [working, setWorking] = useState('');
  const [outcome, setOutcome] = useState<{ id: string; text: string; failed: boolean } | null>(null);
  async function perform(row: Listing, change: Change) {
    if (flight.current) return;
    flight.current = true;
    const name = `${change}:${row.id}:${row.revision}`;
    const operation = operations.current.get(name) ?? crypto.randomUUID();
    operations.current.set(name, operation);
    setWorking(row.id); setOutcome(null);
    try {
      await changeListing(fingerprint, organization, row, change, operation);
      operations.current.delete(name);
      await listings.refetch();
      setOutcome({ id: row.id, text: t.done[change], failed: false });
    } catch (error) {
      await listings.refetch();
      setOutcome({ id: row.id, text: refusal(error, t), failed: true });
    } finally { flight.current = false; setWorking(''); }
  }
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
      const change = row.is_hidden && row.status === 'paused' ? undefined : offered[row.status];
      return <li key={row.id}>
        <div className="l12-name"><strong><bdi>{name}</bdi></strong>
          <span>{statuses[row.status]}{row.is_demo ? ` · ${t.sample}` : ''}</span>
          {row.status === 'paused' && <span>{t.pausedNote}</span>}</div>
        <div className="l12-actions">
          {row.status !== 'paused' && row.status !== 'withdrawn' && <ButtonLink raised variant="outline" aria-label={`${t.edit}: ${name}`}
            href={scopedHref(`/${locale}/seller/listings/${row.id}`, organization || null)}>{t.edit}</ButtonLink>}
          {change && <Button raised variant="outline" aria-label={`${t[change]}: ${name}`} disabled={!!working || listings.isPlaceholderData}
            onClick={() => void perform(row, change)}>{working === row.id ? t.working : t[change]}</Button>}
          {row.status === 'published' && <ButtonLink raised variant="outline" aria-label={`${t.withdraw}: ${name}`}
            href={scopedHref(`/${locale}/seller/withdrawals?listing=${row.id}`, organization || null)}>{t.withdraw}</ButtonLink>}
        </div>
        {outcome?.id === row.id && <p className="bt-text l12-outcome" role={outcome.failed ? 'alert' : 'status'}>{outcome.text}</p>}
      </li>;
    })}</ul>
    {(trail.length > 0 || next) && <nav className="l12-actions" aria-label={t.pages}>
      <Button raised variant="outline" disabled={!trail.length} onClick={() => setTrail(trail.slice(0, -1))}>{t.previous}</Button>
      <Button raised variant="outline" disabled={!next || listings.isPlaceholderData} onClick={() => { if (next) setTrail([...trail, next]); }}>{t.next}</Button>
    </nav>}
  </Card>;
}
