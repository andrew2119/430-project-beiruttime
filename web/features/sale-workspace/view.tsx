'use client';
import { useState } from 'react';
import RecordAction from './record-action';
import { useWorkspaceLocaleNavigation } from './locale-navigation';
import { AnswerArrival } from '@/lib/page-speed/arrival';
import { useSearchParams } from 'next/navigation';
import { Button, ButtonLink, Card, RowSkeleton, Segmented, State, formatAmount, formatNumber } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { useAccessContext } from '@/shell/access-context';
import { ApiError } from '@/lib/api/client';
import { sections, type SaleTab, type SectionName, type SummaryRow, type Workspace } from '@contracts/contracts-comms/seller-workspace';
import { useCurrentListings, sellerRead, workspaceAddress } from './reads';
import { usePageRead } from '@/lib/page-speed/read';
import { copy } from './copy';
import './styles.css';
import { validCatalogPage } from './model';

const tabs:SaleTab[] = ['draft','live','sold','withdrawn'];
const destinations:Record<SectionName,string> = {listings:'seller/listings',sales:'checkout',bids:'seller/dashboard',offers:'seller/dashboard',questions:'seller/dashboard'};
export function recordHref(section:SectionName,row:SummaryRow,locale:string,organization:string|null) {
  const query = new URLSearchParams({expected_revision:String(row.revision),record_id:row.id});
  if (organization) query.set('organization_id',organization);
  if (['bids','offers','questions'].includes(section)) query.set('section',section);
  const detail = section === 'listings' || section === 'sales' ? `/${row.id}` : '';
  return `/${locale}/${destinations[section]}${detail}?${query}`;
}
export default function SaleWorkspace() {
  useWorkspaceLocaleNavigation();
  const access = useAccessContext(), organization = useSearchParams().get('organization_id');
  return <ScopedWorkspace key={`${access.fingerprint}:${organization}`} fingerprint={access.fingerprint} organization={organization}/>;
}
function ScopedWorkspace({fingerprint,organization}:{fingerprint:string|null;organization:string|null}) {
  const locale = useLocale(), t = copy[locale];
  const params = useSearchParams();
  const selectedSection = params.get('section'), selectedRecord = params.get('record_id'), selectedRevision = params.get('expected_revision');
  const [tab,setTab] = useState<SaleTab>('live');
  const [history,setHistory] = useState<Partial<Record<SectionName,string[]>>>({});
  const cursors = Object.fromEntries(Object.entries(history).filter(([,values])=>values.length).map(([name,values])=>[name,values[values.length-1]]));
  const answer = usePageRead(fingerprint ? sellerRead(fingerprint,workspaceAddress(organization,tab,cursors)) : null);
  const refusal = answer.data?.state === 'denied' ? answer.data : null;
  const error = refusal ? new ApiError(refusal.status,'forbidden','') : answer.error;
  const query = {...answer,error,data:answer.data?.state === 'authorized' ? answer.data.value as Workspace : undefined};
  const denied = query.error instanceof ApiError && [401,403].includes(query.error.status);
  const data = denied ? undefined : query.data;
  function changeTab(value:string) {setTab(value as SaleTab);setHistory({});}
  return <PageFrame><PageHeader title={t.title} lead={t.intro}
    actions={<Button variant="outline" disabled={!fingerprint} busy={query.isFetching} onClick={()=>void query.refetch()}>{t.refresh}</Button>}
    tabs={<Segmented label={t.tabs} locale={locale} value={tab} onValueChange={changeTab} options={tabs.map(value=>({value,label:t[value]}))}/>}/>
    <PageBody><AnswerArrival view="seller-workspace-v2">
      {fingerprint && !denied && selectedSection && selectedRecord && selectedRevision && <RecordAction key={`${selectedSection}:${selectedRecord}:${selectedRevision}`} fingerprint={fingerprint} organization={organization} section={selectedSection} recordId={selectedRecord} revision={selectedRevision}/>}
      {fingerprint && !denied && <CurrentListings fingerprint={fingerprint} organization={organization}/>}
      {!fingerprint || denied ? <State kind="error" title={t.denied} body={t.deniedBody}/> : <>
        {query.isError && <State kind="error" title={t.unavailable} body={t.error}><Button onClick={()=>void query.refetch()}>{t.retry}</Button></State>}
        {!data && !query.isError && <div role="status" aria-label={t.loading} aria-busy="true"><RowSkeleton/><RowSkeleton/></div>}
        {data && sections.map(name=>{
          const section = data.sections[name], summary = section.data;
          return <Card key={name}><h2 className="bt-heading">{t[name]}</h2>
            {section.state !== 'available' || !summary ? <State headingLevel={3} kind="error" title={t.unavailable} body={t.recovery}><Button onClick={()=>void query.refetch()}>{t.retry}</Button></State> : <>
              <p className="bt-number">{t.total}: {formatNumber(summary.total,locale)}</p>
              {summary.items.length ? summary.items.map(row=><article className="sw-record" key={row.id}>
                <h3 className="bt-heading">{row.title}</h3><p className="bt-text">{t[row.state]} · {t.revision} {formatNumber(row.revision,locale)}</p>
                {row.is_demo && <p className="bt-caption">{t.sample}</p>}
                {row.amount_minor !== null && <p className="bt-number">{formatAmount(`${Math.floor(row.amount_minor/100)}.${String(row.amount_minor%100).padStart(2,'0')}`,locale,locale === 'ar' ? 'دولار أمريكي' : 'USD',t.missing)}</p>}
                {row.state === 'pending' || row.state === 'held' ? <><p className="bt-text">{t.pendingBody}</p>{row.pending_reason && <p>{t[row.pending_reason]}</p>}{row.next_actor && <p>{t.responsible}: <bdi>{row.next_actor}</bdi></p>}{row.operation_id && <p className="bt-text">{t.reference}: <bdi>{row.operation_id}</bdi></p>}{row.next_review_at && <p>{t.review}: <time dateTime={row.next_review_at}>{new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Beirut',numberingSystem:locale === 'ar' ? 'arab' : 'latn'}).format(new Date(row.next_review_at))}</time></p>}</> : !query.isFetching && !query.isError && (recordHref(name,row,locale,organization) ? <ButtonLink href={recordHref(name,row,locale,organization)!}>{t.open}</ButtonLink> : <p>{t.actionUnavailable}</p>)}
              </article>) : <State headingLevel={3} title={t.empty} body={t.emptyBody}/>}
              <Button variant="outline" disabled={!history[name]?.length || query.isFetching} onClick={()=>setHistory(previous=>({...previous,[name]:previous[name]?.slice(0,-1)}))}>{t.previous}</Button>
              <Button variant="outline" disabled={!summary.next_cursor || query.isFetching} onClick={()=>setHistory(previous=>({...previous,[name]:[...(previous[name]??[]),summary.next_cursor!]}))}>{t.next}</Button>
            </>}
          </Card>;
        })}
      </>}
      <ButtonLink href={`/${locale}/inbox`}>{t.support}</ButtonLink>
    </AnswerArrival></PageBody></PageFrame>;
}

function CurrentListings({fingerprint,organization}:{fingerprint:string;organization:string|null}) {
  const locale=useLocale(), t=copy[locale], [pages,setPages]=useState<string[]>([]);
  const query=useCurrentListings(fingerprint,organization,pages.at(-1)??null);
  const denied=query.error instanceof ApiError && [401,403].includes(query.error.status);
  const data=denied ? undefined : query.data;
  const valid=validCatalogPage(data);
  const scope=organization ? `?organization_id=${encodeURIComponent(organization)}` : '';
  return <Card><h2 className="bt-heading">{t.currentListings}</h2><p className="bt-text">{t.allStates}</p>
    <ButtonLink href={`/${locale}/seller/listings${scope}`}>{t.manage}</ButtonLink><Button variant="outline" busy={query.isFetching} onClick={()=>void query.refetch()}>{t.refresh}</Button>
    {query.isError && <State headingLevel={3} kind="error" title={denied?t.denied:t.unavailable} body={t.recovery}><Button onClick={()=>void query.refetch()}>{t.retry}</Button></State>}
    {!data && query.isFetching && <div role="status" aria-label={t.loading}><RowSkeleton/></div>}
    {valid && <><p className="bt-number">{t.draft}: {formatNumber(data.counts.draft,locale)} · {t.live}: {formatNumber(data.counts.published,locale)} · {t.pending}: {formatNumber(data.counts.publication_pending,locale)}</p>
      {data.items.map(row=><article className="sw-record" key={row.id}><h3 className="bt-heading">{row.facts.brand} {row.facts.model} <bdi>{row.facts.reference}</bdi></h3>
        {row.is_demo && <p className="bt-caption">{t.sample}</p>}
        <p className="bt-text">{row.status==='draft'?t.draft:row.status==='published'?t.live:t.pending}</p>
        {!query.isFetching && !query.isError && <ButtonLink href={`/${locale}/seller/listings/${row.id}${scope}`}>{t.open}</ButtonLink>}
      </article>)}
      {!data.items.length && <State headingLevel={3} title={t.empty} body={t.emptyBody}/>}
      <Button variant="outline" disabled={!pages.length || query.isFetching} onClick={()=>setPages(previous=>previous.slice(0,-1))}>{t.previous}</Button>
      <Button variant="outline" disabled={!data.next_cursor || query.isFetching} onClick={()=>setPages(previous=>[...previous,data.next_cursor!])}>{t.next}</Button>
    </>}
    {data && !valid && <State headingLevel={3} kind="error" title={t.unavailable} body={t.recovery}/>}
  </Card>;
}
