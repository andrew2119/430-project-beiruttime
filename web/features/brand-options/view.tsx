'use client';
import { PageHeader, PageLayout } from '@/shell/page-header';
import Image from 'next/image';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatedList, Button, ButtonLink, Card, Figure, Radio, Segmented, Select, Skeleton, State, Verbatim, formatMoney, formatNumber } from '@beirut-time/ui/foundation';
import { CircleDot, Gem, Layers, Palette } from 'lucide-react';
import type { Configuration, Kind, Option, SelectionWrite } from '@contracts/contracts-catalog/options';
import { ApiError } from '@/lib/api/client';
import { useLocale } from '@/shell/locale-context';
import { businessLabel } from '@/shell/business-name';
import { useSession, useSessionState, refreshSession, signInHref } from '@/features/identity/session';
import { selectMessages } from '@/features/service-directory/select-messages';
import { hasRoute } from '@/registry-loader';
import { optionsApi } from './api';
import { officialBusinesses, offering } from '@/features/business/official-list';
import { matchesAcknowledgedSelection, hasActivePrice } from './model';
import { readPrivatePng } from './images';
import { fencePrivateState } from './access-lease';
import { previewAppearance } from './preview';
import WatchStage from './watch-stage';
import MovementOption from '@/features/movement-option/view';
import ConfigurationReview from './configuration-review';
import en from './en.json';
import ar from './ar.json';

const kinds: Kind[] = ['color','material','dial','sophistication'];
const KIND_ICONS = {color:<Palette/>,material:<Layers/>,dial:<CircleDot/>,sophistication:<Gem/>};
// Tabs carry a word each so the row fits a phone; the full part names stay on the legend and details.
const TAB_LABELS = {color:'tabColor',material:'tabMaterial',dial:'tabDial',sophistication:'tabFinishing'} as const;
type Copy = typeof en;
function errorCopy(error: unknown, t: Copy) {
  if (!(error instanceof ApiError)) return t.genericError;
  if (error.status === 401) return t.signIn;
  if (error.status === 403 || error.status === 404) return t.denied;
  if (error.code.startsWith('stale_') || error.code === 'idempotency_conflict') return t.stale;
  if (error.status >= 500) return t.unavailable;
  if (error.code.includes('reference')) return t.referenceError;
  if (error.status === 409 || error.status === 422) return t.invalid;
  return t.genericError;
}

type InitialState = {initialBrand?:string;initialConfiguration?:string;initialBase?:string;initialCaliber?:string};
export default function BrandOptions(initial: InitialState) {
  const session = useSession();
  const fingerprint=session?.access_fingerprint??null;
  const sessionState=useSessionState();
  // The SDK owns restoration and retry status; do not mirror its external store in local state.
  // Remount all local private state at the same synchronous identity boundary as query state.
  return <Configurator key={fingerprint ?? 'public'} fingerprint={fingerprint}
    identityPending={!session&&sessionState==='restoring'} identityError={!session&&sessionState==='unavailable'}
    retryIdentity={()=>void refreshSession().catch(()=>{/* SDK publishes unavailable for explicit retry. */})} initialBrand={initial.initialBrand} initialConfiguration={initial.initialConfiguration} initialBase={initial.initialBase} initialCaliber={initial.initialCaliber} />;
}

type IdentityState = {fingerprint:string|null;identityPending:boolean;identityError:boolean;retryIdentity:()=>void};
function Configurator({fingerprint,identityPending,identityError,retryIdentity,initialBrand='',initialConfiguration='',initialBase='',initialCaliber=''}: InitialState & IdentityState) {
  const locale = useLocale(), t = locale === 'ar' ? ar : en, queryClient = useQueryClient();
  const [draftBrand,setBrand] = useState(initialBrand), [draftBase,setBase] = useState(initialBase), [draftCaliber,setCaliber] = useState(initialCaliber);
  const [kind,setKind] = useState<Kind>('color'), [chosen,setChosen] = useState('');
  const [configurationId,setConfigurationId] = useState(initialConfiguration);
  const [pending,setPending] = useState(false);
  const [failure,setFailure] = useState<unknown>(null), [message,setMessage] = useState('');
  const [operation,setOperation] = useState<{signature:string;key:string;kind:Kind;body:SelectionWrite}|null>(null);
  const alive = useRef(true);
  const inFlight = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const uploadOperation = useRef<{signature:string;key:string}|null>(null);
  useLayoutEffect(() => fencePrivateState(alive,window), []);
  const configurationQuery = useQuery({queryKey:['brand-options','configuration',fingerprint,configurationId],queryFn:({signal})=>optionsApi.configuration(configurationId,signal),enabled:!!fingerprint&&!!configurationId&&!pending});
  // One canonical snapshot drives bindings, references and summary, including after uncertain writes.
  const ack = fingerprint ? configurationQuery.data??null : null;
  const brand=ack?.brand_id??draftBrand,base=ack?.base_model??draftBase,caliber=ack?.caliber??draftCaliber;
  const references=ack?.reference_ids??[];
  const reconciled=!!ack&&!!operation&&failure instanceof ApiError&&failure.status>=500&&matchesAcknowledgedSelection(ack,operation.kind,operation.body);
  const brandQuery = useInfiniteQuery({queryKey:['brand-options','brands'],initialPageParam:null as string|null,
    queryFn:({signal,pageParam})=>optionsApi.brands(signal,pageParam),getNextPageParam:last=>last.next_after??undefined});
  const listedBrands=brandQuery.data?.pages.flatMap(page=>page.items)??[];
  const officialQuery = useQuery({queryKey:['brand-options','official'],queryFn:({signal})=>officialBusinesses(signal)});
  const allListed = brandQuery.isSuccess&&!brandQuery.hasNextPage;
  const roster = officialQuery.isError ? undefined : officialQuery.data;
  // Official brands that offer customization but have published no options here: named, never offered as a choice.
  const awaiting = allListed&&roster
    ? offering(roster,'customization').filter(item=>!listedBrands.some(listed=>listed.organization_id===item.id)) : [];
  const [beforeName,afterName] = t.awaitingBrand.split('{name}');
  // Several waiting brands share one notice, named as a list, so the part tabs stay on a phone's first screen.
  const [beforeNames,afterNames] = t.awaitingBrands.split('{names}');
  const selectedBrand=listedBrands.some(item=>item.organization_id===brand)?null:brand;
  const catalogQuery = useQuery({queryKey:['brand-options','catalog',brand],queryFn:({signal})=>optionsApi.catalog(brand,signal),enabled:!!brand});
  const savedQuery = useQuery({queryKey:['brand-options','saved',fingerprint],queryFn:({signal})=>optionsApi.configurations(signal),enabled:!!fingerprint});
  const items = (catalogQuery.data?.items ?? []).filter(hasActivePrice);
  const bases = [...new Set(items.flatMap(o=>o.base_models))];
  const calibers = [...new Set(items.filter(o=>o.base_models.includes(base)).flatMap(o=>o.calibers))];
  const supported = items.filter(o=>o.kind===kind&&o.base_models.includes(base)&&o.calibers.includes(caliber));
  const selected = supported.find(o=>o.id===chosen);
  const appearance=useMemo(()=>previewAppearance(ack,selected),[ack,selected]);
  const busy = pending;
  function updateUrl(id:string, brandId:string) {
    const url = new URL(window.location.href);
    if(id) url.searchParams.set('configuration',id); else url.searchParams.delete('configuration');
    if(brandId) url.searchParams.set('brand',brandId); else url.searchParams.delete('brand');
    window.history.replaceState(window.history.state,'',url);
  }
  function updateBindings(nextBase:string,nextCaliber:string) {
    const url=new URL(window.location.href);
    if(nextBase)url.searchParams.set('base',nextBase);else url.searchParams.delete('base');
    if(nextCaliber)url.searchParams.set('caliber',nextCaliber);else url.searchParams.delete('caliber');
    window.history.replaceState(window.history.state,'',url);
  }
  function startNew() {
    setBrand(brand);setBase(base);setCaliber(caliber);
    setConfigurationId('');setChosen('');setMessage('');setFailure(null);setOperation(null);
    updateUrl('',brand);
  }
  async function save() {
    if (!selected?.available || !hasActivePrice(selected) || !fingerprint || inFlight.current) return;
    inFlight.current=true;setPending(true);setFailure(null);setMessage('');
    const id = configurationId || crypto.randomUUID();
    const body = {brand_id:brand,base_model:base,caliber,component:selected.component,option_id:selected.id,
      option_revision:selected.revision,expected_revision:ack?.revision??0,reference_ids:kind==='dial'?references:[]};
    const signature = JSON.stringify({id,kind,body});
    const intent=operation?.signature===signature?operation:{signature,key:crypto.randomUUID(),kind,body};
    setOperation(intent);
    // Keep the resource and operation IDs on timeout: a retry reconciles the original operation.
    setConfigurationId(id);updateUrl(id,brand);
    try {
      const result = await optionsApi.save(id,kind,body,intent.key);
      if (!alive.current) return;
      setMessage(t.saved);setOperation(null);
      queryClient.setQueryData(['brand-options','configuration',fingerprint,id],result);
      void queryClient.invalidateQueries({queryKey:['brand-options','saved',fingerprint]});
    } catch(error) {
      if(alive.current) {
        setFailure(error);
        // An uncertain write invalidates the canonical read in the event that caused it.
        if(error instanceof ApiError&&error.status>=500) void queryClient.invalidateQueries({queryKey:['brand-options','configuration',fingerprint,id]});
      }
    }
    finally { inFlight.current=false;if(alive.current)setPending(false); }
  }
  async function upload(file:File|undefined) {
    if(!file||!ack||inFlight.current) return;
    if(file.size>1048576||file.type!=='image/png') { setMessage(t.referenceError);return; }
    inFlight.current=true;setPending(true);setFailure(null);setMessage('');
    try {
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())),byte=>byte.toString(16).padStart(2,'0')).join('');
      if (!alive.current) return;
      const signature=ack.id+':'+hash;
      if(uploadOperation.current?.signature!==signature)uploadOperation.current={signature,key:crypto.randomUUID()};
      const result=await optionsApi.upload(ack.id,file,uploadOperation.current.key);
      if(alive.current) {
        setMessage(t.referenceSaved);uploadOperation.current=null;
        queryClient.setQueryData<Configuration>(['brand-options','configuration',fingerprint,ack.id],prior=>prior?{...prior,reference_ids:[...new Set([...prior.reference_ids,result.id])]}:prior);
      }
    } catch(error) { if(alive.current)setFailure(error); }
    finally {inFlight.current=false;if(alive.current)setPending(false);if(fileInput.current)fileInput.current.value='';}
  }
  const activeError = (reconciled?null:failure) ?? configurationQuery.error ?? savedQuery.error;
  const returnQuery=new URLSearchParams();
  if(brand)returnQuery.set('brand',brand);
  if(base)returnQuery.set('base',base);
  if(caliber)returnQuery.set('caliber',caliber);
  if(configurationId)returnQuery.set('configuration',configurationId);
  const header=<PageHeader lead={t.eyebrow} title={t.title} count={t.intro}/>;
  const retry=()=>{
    if(officialQuery.isError)void officialQuery.refetch();
    if(brandQuery.isError)void brandQuery.refetch();
    if(brand&&catalogQuery.isError)void catalogQuery.refetch();
  };
  const listFailed=brandQuery.isError&&!brandQuery.data;
  const failedRead=listFailed?brandQuery:brand&&catalogQuery.isError&&!catalogQuery.data?catalogQuery:null;
  const unread=failedRead?.error??null;
  const reference=unread instanceof ApiError?unread.requestId:'';
  // After a retry that fails again, say so, keep the retry and offer the pages that are open.
  const outage=failedRead&&failedRead.errorUpdateCount>1?<div role="alert"><State kind="error" title={t.outTitle} body={t.outBody}>
    {reference&&<p>{t.supportReference}: <Verbatim>{reference}</Verbatim></p>}
    <Button raised variant="outline" onClick={retry}>{t.retry}</Button>
    {hasRoute('/custom-requests')&&<ButtonLink raised variant="outline" href={`/${locale}/custom-requests`}>{t.privateRequests}</ButtonLink>}
    <ButtonLink raised variant="outline" href={`/${locale}/services`}>{t.officialCare}</ButtonLink>
  </State></div>:null;
  // One column puts the part tabs right under the watch, before the pickers; two columns keep them in the card under the pickers.
  // Each place renders its own copy and the other is display:none, so reading and keyboard order always follow what is seen.
  const categories=(place:'stacked'|'wide')=><div className={place==='stacked'?'bo-categories bo-categories-stacked':'bo-categories bo-categories-wide'} inert={busy}><Segmented label={t.chooseCategory} value={kind} locale={locale} onValueChange={value=>{setKind(value as Kind);setChosen('');setMessage('');}} options={kinds.map(value=>({value,label:t[TAB_LABELS[value]],icon:KIND_ICONS[value]}))}/></div>;
  // With no brand to choose and no saved design, the form below would have nothing to work with.
  if(outage&&!identityError&&listFailed&&!brand&&!configurationId&&!savedQuery.data?.items.length)return <PageLayout className="bo-page">{header}{outage}</PageLayout>;
  return <PageLayout className="bo-page">
    {header}
    <div className="bo-layout">
      <figure className="bo-showcase"><div className="bo-stage"><WatchStage label={t.watchFace} turnLabel={t.turn} turnHint={t.turnHint} appearance={appearance}/></div><figcaption className="bo-note">{t.illustration}</figcaption></figure>
      {categories('stacked')}
      <div className="bo-main">
      <Card as="section" className="bo-workbench">
        <section className="bo-binding" aria-label={t.brand}>
          <div><input type="hidden" name="brand" value={brand}/><Select id="bo-brand" label={t.brand} value={brand||null} messages={{...selectMessages(locale),placeholder:t.chooseBrand}} disabled={busy||!!ack}
            onValueChange={value=>{setBrand(value);setBase('');setCaliber('');setChosen('');updateUrl('',value);updateBindings('','');}}
            options={[...(selectedBrand&&catalogQuery.data?[{value:selectedBrand,label:businessLabel(catalogQuery.data.brand.name[locale],locale)}]:[]),...listedBrands.map(b=>({value:b.organization_id,label:businessLabel(b.name[locale],locale)}))]}/></div>
          <div><input type="hidden" name="base_model" value={base}/><Select id="bo-base" label={t.base} value={base||null} messages={{...selectMessages(locale),placeholder:t.chooseBase}} disabled={!brand||busy||!!ack}
            onValueChange={value=>{setBase(value);setCaliber('');setChosen('');updateBindings(value,'');}} options={bases.map(value=>({value,label:value}))}/></div>
          <div><input type="hidden" name="caliber" value={caliber}/><Select id="bo-caliber" label={t.caliber} value={caliber||null} messages={{...selectMessages(locale),placeholder:t.chooseCaliber}} disabled={!base||busy||!!ack}
            onValueChange={value=>{setCaliber(value);setChosen('');updateBindings(base,value);}} options={calibers.map(value=>({value,label:value}))}/></div>
        </section>
        {brandQuery.hasNextPage&&<Button raised variant="outline" disabled={brandQuery.isFetchingNextPage||busy} onClick={()=>void brandQuery.fetchNextPage()}>{brandQuery.isFetchingNextPage?t.loading:t.moreBrands}</Button>}
        {catalogQuery.data?.brand.sample&&<p className="notice">{t.sample}</p>}
        {(brandQuery.isLoading||catalogQuery.isLoading||officialQuery.isLoading)&&<div role="status" className="bo-loading"><Skeleton size="card"/>{t.loading}</div>}
        {outage??((brandQuery.error||catalogQuery.error||officialQuery.isError)&&<div className="notice" role="alert"><p>{t.unavailable}</p><Button raised variant="outline" onClick={retry}>{t.retry}</Button></div>)}
        {allListed&&roster&&!listedBrands.length&&!awaiting.length&&<p className="notice">{t.noBrands}</p>}
        {awaiting.length>0&&<div className="bo-awaiting">
          {awaiting.length===1?<p className="notice"><span>{beforeName}<bdi>{businessLabel(awaiting[0].public_name,locale)}</bdi>{afterName}</span></p>
            :<p className="notice"><span>{beforeNames}{new Intl.ListFormat(locale,{type:'conjunction'}).formatToParts(awaiting.map(item=>businessLabel(item.public_name,locale))).map((part,index)=>part.type==='element'?<bdi key={index}>{part.value}</bdi>:part.value)}{afterNames}</span></p>}
          <ButtonLink raised variant="outline" href={`/${locale}/business`}>{t.allBusinesses}</ButtonLink>
        </div>}
        {categories('wide')}
        {!base||!caliber?<p className="bo-empty">{t.noSelection}</p>:<fieldset className="bo-options" disabled={busy}><legend className="sr-only">{t[kind]}</legend>
          {supported.length?<AnimatedList scopeKey={`${fingerprint??'public'}:${base}:${caliber}:${kind}`} semantics="none" items={supported} getKey={option=>option.id}>{option=><div className="bo-option" data-selected={chosen===option.id}>
            <Radio className="bo-option-title" label={option.label[locale]} name="brand-option" value={option.id} checked={chosen===option.id} disabled={!option.available} onCheckedChange={()=>{setChosen(option.id);setMessage('');}}/>
            <p className="bo-option-meta">{t.component}: {t[option.component]} · {t.revision} <Figure>{formatNumber(option.revision,locale)}</Figure></p>
            <OptionDetails option={option} locale={locale} t={t}/>
            {!option.available&&<p className="notice">{t.invalid}</p>}
          </div>}</AnimatedList>:<p className="bo-empty">{t.empty}</p>}
        </fieldset>}
        {kind==='dial'&&<section className="bo-reference"><h2>{t.privateReference}</h2><p id="bo-reference-help">{t.referenceHelp}</p><input name="private_dial_reference" ref={fileInput} type="file" accept="image/png" disabled={!ack||!fingerprint||busy||references.length>=3} aria-label={t.upload} aria-describedby="bo-reference-help" onChange={e=>{void upload(e.target.files?.[0]);}}/><p>{t.references}: <Figure>{formatNumber(references.length,locale)} / {formatNumber(3,locale)}</Figure></p>{ack&&<div className="bo-private-images">{references.map(id=><PrivateReference key={id} configurationId={ack.id} referenceId={id} label={t.privateReference} failureLabel={t.referenceUnavailable} retryLabel={t.retry}/>)}</div>}</section>}
        {identityPending&&<p className="bo-feedback" role="status">{t.loadingSaved}</p>}
        {!!identityError&&<div className="notice" role="alert"><p>{t.identityUnavailable}</p><Button raised variant="outline" onClick={retryIdentity}>{t.retry}</Button></div>}
        {!fingerprint&&!identityPending&&!identityError&&<div className="bo-signin"><ButtonLink raised href={signInHref('/customize'+(returnQuery.size?'?'+returnQuery:''),locale)}>{t.signIn}</ButtonLink><p>{t.signInBody}</p></div>}
        <div className="bo-actions"><Button raised disabled={!selected?.available||!fingerprint||busy} onClick={()=>void save()}>{busy?t.saving:t.save}<span aria-hidden="true">↗</span></Button>
          {(ack||configurationId)&&<Button raised variant="outline" disabled={busy} onClick={startNew}>{t.new}</Button>}</div>
        <div aria-live="polite" role="status" className="bo-feedback">{busy?t.pending:reconciled?t.saved:message}</div>
        {activeError&&<div role="alert" className="notice"><p>{errorCopy(activeError,t)}</p>{activeError instanceof ApiError&&activeError.requestId&&<Verbatim>{activeError.requestId}</Verbatim>}
          <Button raised variant="outline" disabled={busy} onClick={()=>{setFailure(null);void catalogQuery.refetch();void savedQuery.refetch();if(configurationId)void configurationQuery.refetch();}}>{t.refresh}</Button></div>}
      </Card>
      <Card as="aside" kind="summary" className="bo-summary" aria-label={t.summary}>
        <section><p className="eyebrow">{t.notApproved}</p><h2>{t.summary}</h2>{ack?<><p>{t.savedRevision} <Figure>{formatNumber(ack.revision,locale)}</Figure></p><dl className="bo-saved">{ack.selections.map(s=><div key={`${s.kind}-${s.component}`}><dt>{t[s.kind]} · {t[s.component]}</dt><dd>{s.definition.label[locale]} <small>{t.revision} <Figure>{formatNumber(s.option_revision,locale)}</Figure></small>{!s.current&&<p className="notice">{t.needsReview}</p>}</dd></div>)}</dl>{hasRoute('/custom-requests')&&<ButtonLink raised variant="outline" href={`/${locale}/custom-requests?configuration=${ack.id}&revision=${ack.revision}`}>{t.next}</ButtonLink>}</>:<p>{t.summaryEmpty}</p>}</section>
        {!!savedQuery.data?.items.length&&<div className="bo-resume"><input type="hidden" name="saved_configuration" value={configurationId}/><Select id="bo-resume" label={t.resume} value={configurationId||null} messages={selectMessages(locale)} disabled={busy} onValueChange={value=>{setBrand(brand);setBase(base);setCaliber(caliber);setConfigurationId(value);setChosen('');setFailure(null);setOperation(null);updateUrl(value,'');}} options={savedQuery.data.items.map(c=>({value:c.id,label:`${c.base_model} · ${c.id.slice(0,8)} · ${c.revision}`}))}/></div>}
      </Card>
      </div>
    </div>
    {ack&&<div className="bo-five-review"><MovementOption key={`${fingerprint}:${ack.brand_id}`} brandId={ack.brand_id} sample={catalogQuery.data?.brand.sample??false}/><ConfigurationReview key={`${fingerprint}:${ack.id}:${ack.revision}`} id={ack.id} revision={ack.revision} brand={ack.brand_id} sourcesCurrent={ack.selections.every(selection=>selection.current)}/></div>}
  </PageLayout>;
}

function PrivateReference({configurationId,referenceId,label,failureLabel,retryLabel}: {configurationId:string;referenceId:string;label:string;failureLabel:string;retryLabel:string}) {
  const session=useSession(),token=session?.access_token;
  const [attempt,setAttempt]=useState(0);
  const requestKey=JSON.stringify([session?.access_fingerprint,configurationId,referenceId,attempt]);
  const [result,setResult]=useState<{key:string;url:string;failed:boolean}|null>(null);
  const current=token&&result?.key===requestKey?result:null;
  useEffect(()=>{
    if(!token)return;
    const abort=new AbortController(),alive={current:true};
    const close=fencePrivateState(alive,window,()=>abort.abort());
    void optionsApi.reference(configurationId,referenceId,token,abort.signal)
      .then(blob=>readPrivatePng(blob,abort.signal))
      .then(url=>{if(!abort.signal.aborted)setResult({key:requestKey,url,failed:false});})
      .catch(()=>{if(!abort.signal.aborted)setResult({key:requestKey,url:'',failed:true});});
    return close;
  },[configurationId,referenceId,token,requestKey]);
  if(current?.failed)return <div><p role="status">{failureLabel}</p><Button raised variant="outline" onClick={()=>setAttempt(prior=>prior+1)}>{retryLabel}</Button></div>;
  // Memory-only private data must never enter the public image optimizer.
  return current?.url?<Image unoptimized src={current.url} alt={label} width={120} height={120} onError={()=>setResult({key:requestKey,url:'',failed:true})}/>:<div role="status" aria-label={label} className="bo-private-wait"><Skeleton size="card"/></div>;
}

export function OptionDetails({option,locale,t}: {option:Option;locale:'en'|'ar';t:Copy}) {
  if(option.kind==='color') return <div className="bo-color"><span className="bo-swatch" style={{backgroundColor:/^#[\da-f]{6}$/i.test(option.details.swatch)?option.details.swatch:undefined}} aria-hidden="true"/><p>{option.details.color[locale]} · {option.details.finish[locale]}{option.details.coating&&<> · {t.coating}: {option.details.coating[locale]}</>}</p></div>;
  if(option.kind==='material') return <dl className="bo-details"><div><dt>{t.material}</dt><dd>{option.details.material[locale]}</dd></div><div><dt>{t.grade}</dt><dd><Verbatim>{option.details.grade}</Verbatim></dd></div><div><dt>{t.construction}</dt><dd>{t[option.details.construction]}</dd></div>{option.details.substrate&&<div><dt>{t.substrate}</dt><dd>{option.details.substrate[locale]}</dd></div>}{option.details.thickness_micrometers!==null&&<div><dt>{t.thickness}</dt><dd><Figure>{formatNumber(option.details.thickness_micrometers,locale)}</Figure></dd></div>}</dl>;
  if(option.kind==='dial') return <dl className="bo-details"><div><dt>{t.dial}</dt><dd>{option.details.dial[locale]}</dd></div><div><dt>{t.hands}</dt><dd>{option.details.hands[locale]}</dd></div><div><dt>{t.markers}</dt><dd>{option.details.markers[locale]}</dd></div><div><dt>{t.provenance}</dt><dd>{t[option.details.provenance]}</dd></div><div><dt>{t.source}</dt><dd><Verbatim>{option.details.source_reference}</Verbatim></dd></div></dl>;
  return <div className="bo-package">{(['interventions','exclusions','required_tests'] as const).map(key=><div key={key}><h3>{key==='required_tests'?t.tests:t[key]}</h3><ul>{option.details[key].map((entry,index)=><li key={index}>{entry[locale]}</li>)}</ul></div>)}<p>{t.priceRef}: <Verbatim>{option.details.price_reference}</Verbatim></p>{option.details.currency==='USD'&&Number.isSafeInteger(option.details.price_minor)&&option.details.price_minor>=0?<strong><Figure>{formatMoney(option.details.price_minor,'USD',locale)}</Figure></strong>:<p role="status">{t.unavailable}</p>}<p>{t.priceNote}</p></div>;
}
