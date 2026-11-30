'use client';
import { useRef, useState } from 'react';
import { DirectoryAvailability } from './availability';
import { AnswerArrival } from '@/lib/page-speed/arrival';
import { usePageRead } from '@/lib/page-speed/read';
import { directoryRead, officialRead, businessRead, choiceRead } from './reads';
import { offering } from '@/features/business/official-list';
import { Building2, ArrowRight } from 'lucide-react';
import { Button, ButtonLink, Card, State, Segmented, Select, StatusBadge, AnimatedList, formatNumber } from '@beirut-time/ui/foundation';
import { PageHeader, PageFrame, PageBody } from '@/shell/foundation/page';
import { privateReadDenied } from './private-read';
import { selectMessages } from './select-messages';
import { OfferingMaintenance } from './maintenance';
import { BusinessJobs } from '../brand-assessment/jobs';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale } from '@/shell/locale-context';
import { BusinessName, BusinessNote, hasBusinessNote } from '@/shell/business-name';
import { useAccessContext } from '@/shell/access-context';
import { ApiError } from '@/lib/api/client';
import { useSession } from '@/features/identity/session';
import { SignInAction } from './auth-action';
import type { Business, Capability, Choice, Purpose } from '@contracts/contracts-service/directory';
import type { OfficialBusiness } from '@contracts/contracts-identity/businesses';
import { requestReference } from '@/features/authorized-work/reference';
import MovementOption from '../movement-option/view';
import { directoryPath, useJsonCommand, useCommandMutation } from './api';
import en from './en.json';
import ar from './ar.json';

/** A card is either a published care entry or an official business named without one. */
type Entry = {id:string} & ({listed:Business;named?:undefined}|{listed?:undefined;named:OfficialBusiness});
export default function ServiceDirectory() {
  useSession();
  const access = useAccessContext();
  return <DirectoryAvailability><DirectoryContent key={access.fingerprint ?? 'public'}/></DirectoryAvailability>;
}
function DirectoryContent() {
  const detail = useRef<HTMLElement>(null);
  const session = useSession();
  const [maintained,setMaintained]=useState('');
  const router = useRouter();
  const locale = useLocale(); const t = locale==='ar'?ar:en; const params = useSearchParams();
  const purpose:Purpose = params.get('purpose')==='customization'?'customization':'servicing';
  const access = useAccessContext(); const signedIn = access.roles.includes('buyer');
  const [businessId,setBusinessId] = useState(params.get('business') ?? '');
  const [capability,setCapability] = useState<Capability|null>(null);
  const [profileLocked,setProfileLocked]=useState(false);
  const [movementLocked,setMovementLocked]=useState(false);
  const [cursors,setCursors]=useState<(string|null)[]>([null]);
  const [listedEarlier,setListedEarlier]=useState<string[]>([]);
  const [shownPurpose,setShownPurpose]=useState(purpose);
  // The open business and the page reached belong to the tab they were chosen on.
  if (shownPurpose!==purpose) {
    setShownPurpose(purpose);
    setBusinessId(params.get('business') ?? '');
    setCapability(null);
    setCursors([null]);
    setListedEarlier([]);
  }
  const directory = usePageRead(directoryRead(purpose,cursors.at(-1)??null));
  const businesses = directory.data?.items ?? [];
  const official = usePageRead(officialRead());
  const lastPage = !!directory.data && !directory.data.next_after && !directory.isError;
  // Official businesses that offer this but have published nothing here. Only the last page can tell.
  const published = new Set([...listedEarlier,...businesses.map(item=>item.organization_id)]);
  const roster = official.isError ? undefined : official.data;
  const unpublished = lastPage && roster
    ? offering(roster,purpose).filter(item=>!published.has(item.id)) : [];
  const nonePublished = !directory.isPending && !directory.isError && businesses.length===0;
  // An empty list waits for the official one before saying anything about who offers this.
  const awaitingOfficial = nonePublished && lastPage && official.isPending;
  const nothingShown = nonePublished && (!lastPage || !!roster) && unpublished.length===0;
  // Nothing further to load and no page listed anyone: no business offers this.
  const nothingOffered = nothingShown && lastPage && (cursors.length===1 || !listedEarlier.length);
  const entries:Entry[] = [...businesses.map(item=>({id:item.organization_id,listed:item})),...unpublished.map(item=>({id:item.id,named:item}))];
  const command = useJsonCommand();
  const saved = usePageRead(signedIn && access.fingerprint ? choiceRead(access.fingerprint):null);
  const [accessDenied,setAccessDenied] = useState(false);
  const [hideResult,setHideResult] = useState(false);
  const denied = privateReadDenied(saved.error);
  if (denied && !accessDenied) {
    setAccessDenied(true);
    setHideResult(true);
    setCapability(null);
  } else if (accessDenied && !denied && saved.isSuccess && !saved.isFetching) {
    setAccessDenied(false);
  }
  const privateBlocked = denied || accessDenied || !signedIn;
  const savedChoice = privateBlocked ? null : saved.data?.choice;
  const restorable = savedChoice?.purpose===purpose ? savedChoice : null;
  if (!businessId && restorable) setBusinessId(restorable.organization_id);
  const selectedId = businessId || restorable?.organization_id || '';
  const selectedDetail = usePageRead(/^[0-9a-f-]{36}$/i.test(selectedId) ? businessRead(selectedId):null);
  const selected = businesses.find(item=>item.organization_id===selectedId) ?? (selectedDetail.isError?undefined:selectedDetail.data);
  // The saved choice keeps its name while another business is open.
  const savedElsewhere = usePageRead(restorable && restorable.organization_id!==selectedId ? businessRead(restorable.organization_id):null);
  const savedBusiness = businesses.find(item=>item.organization_id===restorable?.organization_id)
    ?? (restorable && selected?.organization_id===restorable.organization_id?selected:savedElsewhere.data);
  const capabilityOptions = selected?.capabilities.filter(item=>purpose==='customization'?item==='customization':item!=='customization') ?? [];
  const restoredCapability = savedChoice && savedChoice.organization_id===selected?.organization_id && savedChoice.purpose===purpose ? savedChoice.capability : null;
  const preferredCapability = capability ?? restoredCapability;
  const selectedCapability = preferredCapability && capabilityOptions.includes(preferredCapability)?preferredCapability:capabilityOptions[0];
  const mutation = useCommandMutation({mutationFn:()=>command<Choice>(`${directoryPath}/choices`,{organization_id:selected?.organization_id,profile_revision:selected?.revision,capability:selectedCapability,purpose,expected_revision:saved.data?.choice?.revision??0}),onSuccess:()=>{setHideResult(false);void saved.refetch();}});
  const chooseBusiness = (id:string) => {
    setBusinessId(id);setCapability(null);mutation.reset();
    // Public context survives language/reload without persisting credentials or private drafts.
    const url = new URL(window.location.href);
    url.searchParams.set('business',id);
    router.replace(url.pathname+url.search,{scroll:false});
    requestAnimationFrame(()=>{detail.current?.focus({preventScroll:true});detail.current?.scrollIntoView({block:'nearest',behavior:'instant'});});
  };
  const membership = session?.principal.organization_grants?.find(grant=>grant.organization_id===selected?.organization_id);
  const editOwn = (id:string) => {
    setMaintained(id);
    requestAnimationFrame(()=>{const heading=document.getElementById('directory-maintenance');heading?.focus({preventScroll:true});heading?.scrollIntoView({block:'center',behavior:'instant'});});
  };
  // The server total also counts listings that are filtered out, so only a fully loaded list is counted.
  const complete = lastPage && !!roster && cursors.length===1;
  const total = nothingOffered ? 0 : complete ? entries.length : undefined;
  const listHeading = total===undefined ? t.businesses
    : t[`${purpose==='customization'?'countCustomization':'countServicing'}_${new Intl.PluralRules(locale).select(total)}` as const].replace('{count}',formatNumber(total,locale));
  return <PageFrame>
    <PageHeader title={t.title} count={t.intro} tabs={<Segmented disabled={profileLocked||movementLocked||mutation.isPending||mutation.needsRecovery} label={t.capability} value={purpose} locale={locale} onValueChange={value=>{if(value===purpose)return;const url=new URL(window.location.href);mutation.reset();url.searchParams.set('purpose',value);url.searchParams.delete('business');router.replace(url.pathname+url.search,{scroll:false});}} options={[{value:'servicing',label:t.servicing},{value:'customization',label:t.customization}]}/> } tools={<p className="bt-text directory-note">{t.notice}</p>}/><PageBody>
    <OfferingMaintenance business={maintained} onBusinessChange={setMaintained} onLockChange={setProfileLocked}/>
    <BusinessJobs/>
    {privateBlocked && signedIn && <State kind="error" title={t.restored} body={t.authDenied}><Button raised onClick={()=>void saved.refetch()}>{t.retry}</Button></State>}
    {restorable && <p className="directory-restored"><span>{t.restored} · {t[restorable.capability]}</span>{savedBusiness&&<> · <bdi>{savedBusiness.display_name}</bdi></>}{restorable.id&&<> · {t.reference}: <bdi>{requestReference(restorable.id)}</bdi></>}</p>}
    {restorable && <BusinessNote name={savedBusiness?.display_name}/>}
    {selectedDetail.isError && <div className="notice" role="alert"><p>{t.unavailable}</p><Button raised variant="outline" onClick={()=>void selectedDetail.refetch()}>{t.retry}</Button></div>}
    <AnswerArrival view="service-directory"><div className="directory-columns">
      <section aria-label={t.all} className="directory-list"><div className="directory-list-heading"><p>{listHeading}</p><Button raised variant="outline" onClick={()=>{void directory.refetch();void official.refetch();}}>{t.refresh}</Button></div>
        {(directory.isPending && !directory.data || awaitingOfficial) && <State kind="loading" title={t.title} body={t.loading}/>}
        {nothingShown && (nothingOffered
          ? <State title={purpose==='customization'?t.noneCustomization:t.noneServicing} body={t.noneBody}><ButtonLink raised variant="outline" href={`/${locale}/business`}>{t.allBusinesses}</ButtonLink></State>
          : <State title={t.businesses} body={directory.data?.next_after?t.emptyMore:t.emptyEnd}/>)}
        <AnimatedList scopeKey={`directory:${purpose}`} items={entries} getKey={entry=>entry.id}>{({listed,named})=>listed?<Card className={`directory-business ${selected?.organization_id===listed.organization_id?'is-selected':''}`}>
          <div className="directory-business-type"><span className="directory-seal" aria-hidden="true"><Building2/></span><p className="eyebrow">{t[listed.kind]}</p></div>
          <BusinessName name={listed.display_name}/>{listed.sample&&!hasBusinessNote(listed.display_name)&&<p className="directory-demo">{t.sample}</p>}
          <p className="directory-muted">{locale==='ar'?listed.scope_ar:listed.scope_en}</p>
          <ul className="directory-capabilities">{listed.capabilities.map(item=><li key={item}><StatusBadge tone="neutral">{t[item]}</StatusBadge></li>)}</ul>
          <Button raised variant="outline" aria-label={`${t.details}: ${listed.display_name}`} aria-pressed={selected?.organization_id===listed.organization_id} disabled={profileLocked||movementLocked||mutation.isPending||mutation.needsRecovery} onClick={()=>chooseBusiness(listed.organization_id)}>{t.details}<ArrowRight aria-hidden="true" className="direction-arrow"/></Button>
        </Card>:<Card className="directory-business">
          <div className="directory-business-type"><span className="directory-seal" aria-hidden="true"><Building2/></span><p className="eyebrow">{t[named.kind]}</p></div>
          <BusinessName name={named.public_name}/>{named.sample&&!hasBusinessNote(named.public_name)&&<p className="directory-demo">{t.sample}</p>}
          <p className="directory-muted">{t.unpublished}</p>
          <ul className="directory-capabilities"><li><StatusBadge tone="neutral">{t[purpose]}</StatusBadge></li></ul>
          <ButtonLink raised variant="outline" aria-label={`${t.allBusinesses}: ${named.public_name}`} href={`/${locale}/business`}>{t.allBusinesses}</ButtonLink>
        </Card>}</AnimatedList>
        {(directory.isError||official.isError)&&<State kind="error" title={t.title} body={t.unavailable}><Button raised onClick={()=>{if(directory.isError)void directory.refetch();if(official.isError)void official.refetch();}}>{t.retry}</Button></State>}
        {cursors.length>1&&<Button raised variant="outline" disabled={profileLocked||movementLocked||mutation.isPending||mutation.needsRecovery} onClick={()=>setCursors(value=>value.slice(0,-1))}>{t.previous}</Button>}
        {directory.data?.next_after&&<Button raised variant="outline" disabled={directory.isFetching||profileLocked||movementLocked||mutation.isPending||mutation.needsRecovery} onClick={()=>{setListedEarlier(value=>[...value,...businesses.map(item=>item.organization_id)]);setCursors(value=>[...value,directory.data?.next_after??null]);}}>{t.more}</Button>}
      </section>
      <aside ref={detail} tabIndex={-1} className="directory-detail" aria-label={t.scope}>{!selected?(!nothingOffered&&!(nonePublished&&unpublished.length)&&<State title={t.select} body={t.selectBody}/>):<>
        <Card><p className="eyebrow">{t.scope}</p><BusinessName name={selected.display_name}/><p>{locale==='ar'?selected.scope_ar:selected.scope_en}</p>
          <h3>{t.visit}</h3><p><bdi dir="auto">{selected.contact}</bdi></p><p>{locale==='ar'?selected.visit_ar:selected.visit_en}</p>
          {membership ? <div className="directory-own"><p>{t.ownBusiness}</p>{membership.permissions.includes('business.jobs.write')&&<Button raised variant="outline" disabled={profileLocked} onClick={()=>editOwn(membership.organization_id)}>{t.editEntry}</Button>}</div>
          : privateBlocked && signedIn ? <State kind="error" title={t.restored} body={t.authDenied}><Button raised onClick={()=>void saved.refetch()}>{t.retry}</Button></State> : <form onSubmit={event=>{event.preventDefault();mutation.mutate();}}><Select disabled={profileLocked||movementLocked||mutation.isPending||mutation.needsRecovery} label={t.capability} messages={selectMessages(locale)} value={selectedCapability??null} onValueChange={value=>{setCapability(value as Capability);mutation.reset();}} options={capabilityOptions.map(item=>({value:item,label:t[item]}))}/>
            {!hideResult&&mutation.isSuccess&&<p className="notice" role="status">{t.saved}</p>}
            {mutation.isError&&<p role="alert">{mutation.error instanceof ApiError&&mutation.error.code==='stale_revision'?t.stale:t.error}</p>}
            {saved.isError&&<p role="alert">{t.savedUnavailable}<Button raised type="button" variant="outline" onClick={()=>void saved.refetch()}>{t.retry}</Button></p>}
            {signedIn?<Button raised type="submit" aria-busy={mutation.isPending} disabled={mutation.isPending||saved.isPending||saved.isError||!selectedCapability}>{mutation.isPending?t.saving:mutation.needsRecovery?t.retryOriginal:t.choose}</Button>:<SignInAction next={`/services?purpose=${purpose}&business=${selected.organization_id}`} label={t.signin}/>}
          </form>}
        </Card>
        {selected.kind==='brand'&&selected.capabilities.includes('customization')&&<MovementOption key={`${selected.organization_id}:${access.fingerprint}`} onLockChange={setMovementLocked} brandId={selected.organization_id} sample={selected.sample}/>}
      </>}</aside>
    </div></AnswerArrival>
  </PageBody></PageFrame>;
}
