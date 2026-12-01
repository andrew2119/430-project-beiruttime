'use client';
import { PageHeader, PageLayout } from '@/shell/page-header';
import Image from 'next/image';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, ButtonLink, Card, Input, Select, Label, Radio, Skeleton, AnimatedList, Textarea, State } from '@beirut-time/ui';
import { formatUsd, Segmented, Figure, Verbatim, formatMoney, formatNumber } from '@beirut-time/ui/foundation';
import { CircleDot, Gem, Layers, Palette } from 'lucide-react';
import type { Brand, Component, Configuration, EngravingDetails, Kind, Localized, Option, SelectionWrite } from '@contracts/contracts-catalog/options';
import { ApiError } from '@/lib/api/client';
import { useLocale } from '@/shell/locale-context';
import { businessLabel, BusinessNote } from '@/shell/business-name';
import { useSession, useSessionState, refreshSession, signInHref } from '@/features/identity/session';
import { hasRoute } from '@/registry-loader';
import { optionsApi } from './api';
import { officialBusinesses, offering } from '@/features/business/official-list';
import { COMPONENT_ORDER, KIND_ORDER, matchesAcknowledgedSelection, hasActivePrice, priceChange, requestAccepts, engravingLines } from './model';
import { readPrivatePng } from './images';
import { fencePrivateState } from './access-lease';
import { previewAppearance, type PreviewChoice } from './preview';
import WatchStage from './watch-stage';
import MovementOption from '@/features/movement-option/view';
import ConfigurationReview from './configuration-review';
import en from './en.json';
import ar from './ar.json';
import { LISTS } from './lists';
import { Swatch } from './swatch';

// The parts a buyer can personalize, shown while no brand offers them yet.
const EXPLAINED_PARTS: Component[] = ['case','bezel','crystal','dial','markers','hands','crown','strap'];
// The four kinds of choice, one word per tab so the row fits a phone; Finishing also holds the engraving.
const TABS = ['color','material','dial','sophistication'] as const;
type Tab = typeof TABS[number];
const TAB_LABELS = {color:'tabColor',material:'tabMaterial',dial:'tabDial',sophistication:'tabFinishing'} as const;
const TAB_ICONS = {color:<Palette/>,material:<Layers/>,dial:<CircleDot/>,sophistication:<Gem/>};
const TAB_KINDS: Record<Tab,Kind[]> = {color:['color'],material:['material'],dial:['dial'],sophistication:['sophistication','engraving']};
type Copy = typeof en;
type Line = PreviewChoice & {label:Localized;revision:number;saved:boolean;current:boolean;text?:string};
const choiceKey = (choice:{kind:Kind;component:Component}) => `${choice.kind}:${choice.component}`;
// A slow answer can outlast the client's read deadline, so a catalog read asks again before reporting it unavailable.
const retrySlowRead = (failures:number,error:Error) => failures<2&&error instanceof ApiError&&error.status===503;
// A brand that offers only engraving is shown as one line beside the configurator, not as a brand to build on.
// A catalog that does not say which kinds a brand offers counts as a full configurator.
const engravingOnly = (brand:Brand) => !!brand.option_kinds?.length&&brand.option_kinds.every(kind=>kind==='engraving');
function priceText(price:number|null, locale:'en'|'ar', t:Copy) {
  if(price===null)return t.quoted;
  return price===0?t.included:<Figure>{'+'+formatUsd(price,locale)}</Figure>;
}
export function errorCopy(error: unknown, t: Copy) {
  if (!(error instanceof ApiError)) return t.genericError;
  if (error.status === 401) return t.signIn;
  if (error.status === 403 || error.status === 404) return t.denied;
  if (error.code.startsWith('stale_') || error.code === 'idempotency_conflict') return t.stale;
  if (error.status >= 500) return t.unavailable;
  if (error.code.includes('reference')) return t.referenceError;
  // The server's own words for an engraving it will not engrave.
  if (error.code === 'invalid_engraving') return t.engravingRefused;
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
  const locale = useLocale(), t = locale === 'ar' ? ar : en, l = LISTS[locale], queryClient = useQueryClient();
  const [draftBrand,setBrand] = useState(initialBrand), [draftBase,setBase] = useState(initialBase), [draftCaliber,setCaliber] = useState(initialCaliber);
  const [tab,setTab] = useState<Tab|''>(''), [part,setPart] = useState<Component|''>(''), [picks,setPicks] = useState<Record<string,string>>({});
  const [typed,setTyped] = useState<Record<string,string>>({});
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
  const references=ack?.reference_ids??[];
  const reconciled=!!ack&&!!operation&&failure instanceof ApiError&&failure.status>=500&&matchesAcknowledgedSelection(ack,operation.kind,operation.body);
  const brandQuery = useInfiniteQuery({queryKey:['brand-options','brands'],initialPageParam:null as string|null,
    queryFn:({signal,pageParam})=>optionsApi.brands(signal,pageParam),getNextPageParam:last=>last.next_after??undefined,retry:retrySlowRead});
  const listedBrands=brandQuery.data?.pages.flatMap(page=>page.items)??[];
  const fullBrands=listedBrands.filter(item=>!engravingOnly(item)), engravingBrands=listedBrands.filter(engravingOnly);
  // With a single brand, base model or caliber there is nothing to choose, so the page opens on it.
  const onlyBrand=fullBrands.length===1&&!brandQuery.hasNextPage?fullBrands[0].organization_id:'';
  const brand=ack?.brand_id??(draftBrand||onlyBrand);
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
  const catalogQuery = useQuery({queryKey:['brand-options','catalog',brand],queryFn:({signal})=>optionsApi.catalog(brand,signal),enabled:!!brand,retry:retrySlowRead});
  const savedQuery = useQuery({queryKey:['brand-options','saved',fingerprint],queryFn:({signal})=>optionsApi.configurations(signal),enabled:!!fingerprint});
  const items = (catalogQuery.data?.items ?? []).filter(hasActivePrice);
  const engravingBrand = !!items.length&&items.every(o=>o.kind==='engraving');
  const bases = [...new Set(items.flatMap(o=>o.base_models))];
  const base=ack?.base_model??(draftBase||(bases.length===1?bases[0]:''));
  const calibers = [...new Set(items.filter(o=>o.base_models.includes(base)).flatMap(o=>o.calibers))];
  const caliber=ack?.caliber??(draftCaliber||(calibers.length===1?calibers[0]:''));
  const fitting = items.filter(o=>o.base_models.includes(base)&&o.calibers.includes(caliber));
  // Until the buyer picks a tab, start on the first one this watch has choices for.
  const activeTab:Tab = tab||(TABS.find(value=>fitting.some(o=>TAB_KINDS[value].includes(o.kind)))??'color');
  const inTab = fitting.filter(o=>TAB_KINDS[activeTab].includes(o.kind));
  const parts = COMPONENT_ORDER.filter(component=>inTab.some(o=>o.component===component));
  const activePart = part&&parts.includes(part)?part:parts[0];
  const groups = KIND_ORDER.filter(kind=>TAB_KINDS[activeTab].includes(kind)).map(kind=>({kind,options:fitting.filter(o=>o.component===activePart&&o.kind===kind)})).filter(group=>group.options.length);
  const saved = new Map((ack?.selections??[]).map(selection=>[choiceKey(selection),selection]));
  // The engraving as typed, checked against the brand's line limits; null while empty or over a limit.
  const engravingText = (o:Option) => o.kind==='engraving'&&typed[choiceKey(o)]!==undefined?engravingLines(typed[choiceKey(o)],o.details.max_lines,o.details.max_line_length):null;
  // A pick counts only while the brand still offers it and it differs from what is saved.
  const unsaved = fitting.filter(o=>{
    const key=choiceKey(o),prior=saved.get(key);
    if(!o.available||picks[key]!==o.id)return false;
    if(o.kind==='engraving'){const text=engravingText(o);return text!==null&&!(prior?.option_id===o.id&&prior.option_revision===o.revision&&prior.engraving_text===text);}
    return !(prior?.option_id===o.id&&prior.option_revision===o.revision);
  });
  const lines = new Map<string,Line>();
  for(const s of ack?.selections??[])lines.set(choiceKey(s),{kind:s.kind,component:s.component,label:s.definition.label,details:s.definition.details,revision:s.option_revision,saved:true,current:s.current,text:s.engraving_text??undefined});
  for(const o of unsaved)lines.set(choiceKey(o),{kind:o.kind,component:o.component,label:o.label,details:o.details,revision:o.revision,saved:false,current:true,text:engravingText(o)??undefined});
  const choices = [...lines.values()].sort((a,b)=>COMPONENT_ORDER.indexOf(a.component)-COMPONENT_ORDER.indexOf(b.component)||KIND_ORDER.indexOf(a.kind)-KIND_ORDER.indexOf(b.kind));
  const prices = choices.map(choice=>priceChange(choice.kind,choice.details));
  const total = prices.reduce<number>((sum,price)=>sum+(price??0),0), partlyQuoted=prices.includes(null);
  // With only quoted choices there is no price change to add up, so the total says it waits for the quote.
  const totalText = prices.length&&prices.every(price=>price===null)?t.quoted:<Figure>{'+'+formatUsd(total,locale)}</Figure>;
  const appearance = previewAppearance(choices);
  // The case-back text the buyer is typing, else the saved one; the 3D watch turns to its back to show it.
  const engraving = choices.find(choice=>choice.kind==='engraving')?.text ?? '';
  const engravingStep = groups.some(group=>group.kind==='engraving');
  const busy = pending;
  const requestable = !!ack&&requestAccepts(ack);
  // Official brands that offer customization but published nothing here still show, so the page is only empty without them.
  const noBrandOffers = allListed&&!!roster&&!listedBrands.length&&!awaiting.length;
  const empty = noBrandOffers&&!brand&&!configurationId&&(!fingerprint||(!!savedQuery.isSuccess&&!savedQuery.data?.items.length));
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
    setConfigurationId('');setPicks({});setTyped({});setMessage('');setFailure(null);setOperation(null);
    updateUrl('',brand);
  }
  function choose(option:Option) {
    setPicks({...picks,[choiceKey(option)]:option.id});setMessage('');
  }
  function engrave(option:Option, text:string) {
    setPicks({...picks,[choiceKey(option)]:option.id});setTyped({...typed,[choiceKey(option)]:text});setMessage('');
  }
  async function save() {
    if (!unsaved.length || !fingerprint || inFlight.current) return;
    inFlight.current=true;setPending(true);setFailure(null);setMessage('');
    const id = configurationId || crypto.randomUUID();
    // Keep the resource and operation IDs on timeout: a retry reconciles the original operation.
    setConfigurationId(id);updateUrl(id,brand);
    let revision=ack?.revision??0;
    try {
      // One choice per request: each write names the revision the previous one returned.
      for(const option of unsaved) {
        const kind=option.kind;
        const text=engravingText(option);
        const body:SelectionWrite = {brand_id:brand,base_model:base,caliber,component:option.component,option_id:option.id,
          option_revision:option.revision,expected_revision:revision,reference_ids:kind==='dial'?references:[],...(text!==null?{engraving_text:text}:{})};
        const signature = JSON.stringify({id,kind,body});
        const intent=operation?.signature===signature?operation:{signature,key:crypto.randomUUID(),kind,body};
        setOperation(intent);
        const result = await optionsApi.save(id,kind,body,intent.key);
        if (!alive.current) return;
        revision=result.revision;setOperation(null);
        queryClient.setQueryData(['brand-options','configuration',fingerprint,id],result);
      }
      setPicks({});setTyped({});setMessage(t.saved);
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
  const header=<PageHeader lead={t.eyebrow} title={t.title} count={<span className="bo-intro">{t.intro}</span>}/>;
  const retry=()=>{
    if(officialQuery.isError)void officialQuery.refetch();
    if(brandQuery.error||catalogQuery.error){void brandQuery.refetch();if(brand)void catalogQuery.refetch();}
  };
  // Offer the retry only once every read has settled: a press while another read is still
  // being asked again would be spent before that read fails, and the outage would never show.
  const settling=brandQuery.isFetching||catalogQuery.isFetching||officialQuery.isFetching;
  const listFailed=brandQuery.isError&&!brandQuery.data;
  const failedRead=listFailed?brandQuery:brand&&catalogQuery.isError&&!catalogQuery.data?catalogQuery:null;
  const unread=failedRead?.error??null;
  const reference=unread instanceof ApiError?unread.requestId:'';
  // After a retry that fails again, say so, keep the retry and offer the pages that are open.
  const outage=failedRead&&failedRead.errorUpdateCount>1?<div role="alert"><State kind="error" title={t.outTitle} body={t.outBody}>
    {reference&&<p>{t.supportReference}: <Verbatim>{reference}</Verbatim></p>}
    <Button raised variant="outline" onClick={retry}>{t.retry}</Button>
    {hasRoute('/custom-requests')&&<ButtonLink chonk variant="outline" href={`/${locale}/custom-requests`}>{t.privateRequests}</ButtonLink>}
    <ButtonLink chonk variant="outline" href={`/${locale}/services`}>{t.officialCare}</ButtonLink>
  </State></div>:null;
  // With no brand to choose and no saved design, the form below would have nothing to work with.
  if(outage&&!identityError&&listFailed&&!brand&&!configurationId&&!savedQuery.data?.items.length)return <PageLayout className="bo-page">{header}{outage}</PageLayout>;
  // One column puts the part tabs right under the watch, before the pickers; two columns keep them in the card under the pickers.
  // Each place renders its own copy and the other is display:none, so reading and keyboard order always follow what is seen.
  const categories=(place?:'stacked'|'wide')=><div className={place==='stacked'?'bo-categories bo-categories-stacked':place==='wide'?'bo-categories bo-categories-wide':'bo-categories'} inert={busy}><Segmented label={t.chooseKind} value={activeTab} locale={locale} onValueChange={value=>{setTab(value as Tab);setPart('');setMessage('');}} options={TABS.map(value=>({value,label:t[TAB_LABELS[value]],icon:TAB_ICONS[value]}))}/></div>;
  const stage=<div className="bo-stage"><WatchStage label={t.watchFace} turnLabel={t.turn} turnHint={t.turnHint} appearance={appearance} engraving={engraving} back={engravingStep||engravingBrand}/></div>;
  if(empty) return <PageLayout className="bo-page">
    {header}
    <div className="bo-layout">
      <div className="bo-showcase">{stage}<p className="bo-note">{t.illustration}</p></div>
      {categories('stacked')}
      <Card className="bo-explain">
        <p className="eyebrow">{t.emptyEyebrow}</p><h2>{t.emptyTitle}</h2><p>{t.emptyBody}</p>
        {categories('wide')}<h3>{t.emptyPartsTitle}</h3><ul className="bo-parts">{EXPLAINED_PARTS.map(component=><li key={component}>{l.parts[component]}</li>)}</ul>
        <h3>{t.emptyStepsTitle}</h3><ol>{l.emptySteps.map(step=><li key={step}>{step}</li>)}</ol>
        <div className="bo-actions"><ButtonLink chonk href={`/${locale}/watches`}>{t.browse}</ButtonLink></div>
      </Card>
    </div>
  </PageLayout>;
  return <PageLayout className="bo-page">
    {header}
    <div className="bo-layout">
      <div className="bo-showcase">
        {stage}
        {!!choices.length&&<p className="bo-total"><span>{t.priceChange}</span><strong>{totalText}</strong></p>}
        <p className="bo-note bo-still-note">{t.stillNote}</p>
        <p className="bo-note">{t.illustration}</p>
      </div>
      {categories('stacked')}
      <div className="bo-main">
        <Card className="bo-workbench">
          {(!!brand||!!listedBrands.length)&&<section className="bo-binding" aria-label={t.brand}>
            <div><Label htmlFor="bo-brand">{t.brand}</Label><input type="hidden" name="brand" value={brand}/><Select id="bo-brand" value={brand} placeholder={t.chooseBrand} disabled={busy||!!ack}
              onValueChange={value=>{setBrand(value);setBase('');setCaliber('');setPicks({});updateUrl('',value);updateBindings('','');}}
              options={[...(selectedBrand&&catalogQuery.data?[{value:selectedBrand,label:businessLabel(catalogQuery.data.brand.name[locale],locale)}]:[]),...listedBrands.map(b=>({value:b.organization_id,label:businessLabel(b.name[locale],locale)}))]}/></div>
            {!(engravingBrand&&bases.length===1&&calibers.length===1)&&<><div><Label htmlFor="bo-base">{t.base}</Label><input type="hidden" name="base_model" value={base}/><Select id="bo-base" value={base} placeholder={t.chooseBase} disabled={!brand||busy||!!ack}
              onValueChange={value=>{setBase(value);setCaliber('');setPicks({});updateBindings(value,'');}} options={bases.map(value=>({value,label:value}))}/></div>
            <div><Label htmlFor="bo-caliber">{t.caliber}</Label><input type="hidden" name="caliber" value={caliber}/><Select id="bo-caliber" value={caliber} placeholder={t.chooseCaliber} disabled={!base||busy||!!ack}
              onValueChange={value=>{setCaliber(value);setPicks({});updateBindings(base,value);}} options={calibers.map(value=>({value,label:value}))}/></div></>}
          </section>}
          {engravingBrands.filter(item=>item.organization_id!==brand).map(item=><div key={item.organization_id} className="bo-brand-line">
            <div><p><strong><bdi>{item.name[locale]}</bdi></strong> · {t.engravingLine}</p><BusinessNote name={item.name[locale]}/></div>
            <Button raised variant="outline" disabled={busy||!!ack} onClick={()=>{setBrand(item.organization_id);setBase('');setCaliber('');setPicks({});setTyped({});updateUrl('',item.organization_id);updateBindings('','');}}>{t.engravingOpen}</Button>
          </div>)}
          {brandQuery.hasNextPage&&<Button raised variant="outline" disabled={brandQuery.isFetchingNextPage||busy} onClick={()=>void brandQuery.fetchNextPage()}>{brandQuery.isFetchingNextPage?t.loading:t.moreBrands}</Button>}
          {catalogQuery.data?.brand.sample&&!engravingBrand&&<p className="notice">{t.sample}</p>}
          {(brandQuery.isLoading||catalogQuery.isLoading||officialQuery.isLoading||(settling&&!!(brandQuery.error||catalogQuery.error||officialQuery.isError)))&&<div role="status" className="bo-loading"><Skeleton/>{t.loading}</div>}
          {outage??((brandQuery.error||catalogQuery.error||officialQuery.isError)&&!settling&&<div className="notice" role="alert"><p>{t.unavailable}</p><Button raised variant="outline" onClick={retry}>{t.retry}</Button></div>)}
          {noBrandOffers&&<p className="notice">{t.noBrands}</p>}
          {awaiting.length>0&&<div className="bo-awaiting">
            {awaiting.length===1?<p className="notice"><span>{beforeName}<bdi>{businessLabel(awaiting[0].public_name,locale)}</bdi>{afterName}</span></p>
              :<p className="notice"><span>{beforeNames}{new Intl.ListFormat(locale,{type:'conjunction'}).formatToParts(awaiting.map(item=>businessLabel(item.public_name,locale))).map((part,index)=>part.type==='element'?<bdi key={index}>{part.value}</bdi>:part.value)}{afterNames}</span></p>}
            <ButtonLink chonk variant="outline" href={`/${locale}/business`}>{t.allBusinesses}</ButtonLink>
          </div>}
          {categories('wide')}
          {!base||!caliber?((!!brand||!!listedBrands.length)&&<p className="bo-empty">{t.noSelection}</p>):!activePart?(!catalogQuery.isLoading&&<p className="bo-empty">{t.empty}</p>):<>
            <div className="bo-part-row" inert={busy}><Segmented label={t.chooseCategory} value={activePart} locale={locale} onValueChange={value=>{setPart(value as Component);setMessage('');}} options={parts.map(value=>({value,label:l.parts[value]}))}/></div>
            {groups.map(group=>group.kind==='engraving'?<fieldset key={`${activePart}:${group.kind}`} className="bo-options" disabled={busy}><legend>{l.groups[group.kind]}</legend>
              {group.options.map(option=>option.kind==='engraving'&&<EngravingField key={option.id} option={option} locale={locale} t={t}
                value={typed[choiceKey(option)]??saved.get(choiceKey(option))?.engraving_text??''} typed={typed[choiceKey(option)]!==undefined}
                onChange={text=>engrave(option,text)}/>)}
            </fieldset>:<fieldset key={`${activePart}:${group.kind}`} className="bo-options" disabled={busy}><legend>{l.groups[group.kind]}</legend>
              <AnimatedList items={group.options} getKey={option=>option.id}>{option=>{
                const key=choiceKey(option),checked=(picks[key]??saved.get(key)?.option_id)===option.id;
                // The radio's label is stretched over the whole row in the stylesheet, so a press anywhere chooses it.
                return <div className="bo-option" data-selected={checked}>
                  <div className="bo-option-head"><Swatch value={(option.kind==='color'||option.kind==='material'||option.kind==='dial')&&typeof option.details.swatch==='string'?option.details.swatch:''}/>
                    <Radio className="bo-option-title" name={`bo-${key}`} value={option.id} checked={checked} disabled={!option.available} onChange={()=>choose(option)}>{option.label[locale]}</Radio>
                    <span className="bo-price">{priceText(priceChange(option.kind,option.details),locale,t)}</span></div>
                  <details className="bo-more"><summary>{t.details}</summary><OptionDetails option={option} locale={locale} t={t}/></details>
                  {!option.available&&<p className="notice">{t.invalid}</p>}
                </div>;
              }}</AnimatedList>
            </fieldset>)}
          </>}
          {activePart==='dial'&&groups.some(group=>group.kind==='dial')&&<section className="bo-reference"><h2>{t.privateReference}</h2><p id="bo-reference-help">{t.referenceHelp}</p>{ack&&fingerprint&&<><Input name="private_dial_reference" ref={fileInput} type="file" accept="image/png" disabled={busy||references.length>=3} aria-label={t.upload} aria-describedby="bo-reference-help" onChange={e=>{void upload(e.target.files?.[0]);}}/><p>{t.references}: <Figure>{formatNumber(references.length,locale)} / {formatNumber(3,locale)}</Figure></p><div className="bo-private-images">{references.map(id=><PrivateReference key={id} configurationId={ack.id} referenceId={id} label={t.privateReference} failureLabel={t.referenceUnavailable} retryLabel={t.retry}/>)}</div></>}</section>}
        </Card>
        <Card className="bo-summary" aria-label={t.summary}>
          <div><h2>{t.summary}</h2></div>
          {ack&&<p className="bo-note">{t.savedNote}</p>}
          {choices.length?<><dl className="bo-saved">{choices.map(choice=><div key={choiceKey(choice)}><dt>{l.parts[choice.component]} · {l.groups[choice.kind]}</dt>
              <dd><span>{choice.label[locale]}</span><span className="bo-price">{priceText(priceChange(choice.kind,choice.details),locale,t)}</span>
                {choice.text&&<span className="bo-engraved" dir="auto">{choice.text}</span>}
                <small>{choice.saved?t.savedChoice:t.unsaved}</small>{!choice.current&&<p className="notice">{t.needsReview}</p>}</dd></div>)}</dl>
            <p className="bo-total"><span>{t.priceChange}</span><strong>{totalText}</strong></p>
            <p className="bo-note">{t.priceBase}{partlyQuoted&&<> {t.priceQuoted}</>}</p></>:<p className="bo-note">{t.summaryEmpty}</p>}
          {identityPending&&<p className="bo-feedback" role="status">{t.loadingSaved}</p>}
          {!!identityError&&<div className="notice" role="alert"><p>{t.identityUnavailable}</p><Button raised variant="outline" onClick={retryIdentity}>{t.retry}</Button></div>}
          {!fingerprint&&!identityPending&&!identityError&&<div className="bo-signin"><ButtonLink chonk href={signInHref('/customize'+(returnQuery.size?'?'+returnQuery:''),locale)}>{t.signIn}</ButtonLink><p>{t.signInBody}</p></div>}
          {fingerprint&&<div className="bo-actions"><Button chonk disabled={!unsaved.length||busy} onClick={()=>void save()}>{busy?t.saving:t.save}</Button>
            {(!!unsaved.length||!!Object.keys(typed).length)&&<Button raised variant="outline" disabled={busy} onClick={()=>{setPicks({});setTyped({});setMessage('');}}>{t.clear}</Button>}
            {(ack||configurationId)&&<Button raised variant="outline" disabled={busy} onClick={startNew}>{t.new}</Button>}</div>}
          <div aria-live="polite" role="status" className="bo-feedback">{busy?t.pending:reconciled&&!unsaved.length?t.saved:message}</div>
          {activeError&&<div role="alert" className="notice"><p>{errorCopy(activeError,t)}</p>
            <Button raised variant="outline" disabled={busy} onClick={()=>{setFailure(null);void catalogQuery.refetch();void savedQuery.refetch();if(configurationId)void configurationQuery.refetch();}}>{t.refresh}</Button></div>}
          {ack&&hasRoute('/custom-requests')&&(requestable?<ButtonLink chonk variant="outline" href={`/${locale}/custom-requests?configuration=${ack.id}&revision=${ack.revision}`}>{t.next}</ButtonLink>:<p className="bo-note">{t.requestLimit}</p>)}
          {!!savedQuery.data?.items.length&&<div className="bo-resume"><Label htmlFor="bo-resume">{t.resume}</Label><input type="hidden" name="saved_configuration" value={configurationId}/><Select id="bo-resume" value={configurationId} disabled={busy} onValueChange={value=>{setBrand(brand);setBase(base);setCaliber(caliber);setConfigurationId(value);setPicks({});setFailure(null);setOperation(null);updateUrl(value,'');}} options={savedQuery.data.items.map((c,index)=>({value:c.id,label:`${c.base_model} · ${t.design} ${index+1}`}))}/></div>}
        </Card>
      </div>
    </div>
    {ack&&!engravingBrand&&<div className="bo-five-review"><MovementOption key={`${fingerprint}:${ack.brand_id}`} brandId={ack.brand_id} sample={catalogQuery.data?.brand.sample??false}/>{requestable&&<ConfigurationReview key={`${fingerprint}:${ack.id}:${ack.revision}`} id={ack.id} revision={ack.revision} brand={ack.brand_id} sourcesCurrent={ack.selections.every(selection=>selection.current)}/>}</div>}
  </PageLayout>;
}

function EngravingField({option,locale,t,value,typed,onChange}: {option:Option&{kind:'engraving'};locale:'en'|'ar';t:Copy;value:string;typed:boolean;onChange:(text:string)=>void}) {
  const details:EngravingDetails=option.details, id=`bo-engraving-${option.id}`;
  const valid=engravingLines(value,details.max_lines,details.max_line_length)!==null;
  const limits=t.engravingLimits.replace('{lines}',formatNumber(details.max_lines,locale)).replace('{length}',formatNumber(details.max_line_length,locale));
  return <div className="bo-option bo-engraving" data-selected={valid}>
    <div className="bo-option-head"><Label htmlFor={id} className="bo-option-title">{option.label[locale]}</Label><span className="bo-price">{priceText(priceChange(option.kind,option.details),locale,t)}</span></div>
    <Textarea id={id} name="engraving_text" dir="auto" rows={details.max_lines} value={value} disabled={!option.available}
      aria-describedby={`${id}-help`} aria-invalid={typed&&!!value&&!valid} onChange={event=>onChange(event.target.value)}/>
    <p id={`${id}-help`} className="bo-option-meta">{typed&&value&&!valid?t.engravingInvalid:limits}</p>
  </div>;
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
  return current?.url?<Image unoptimized src={current.url} alt={label} width={120} height={120} onError={()=>setResult({key:requestKey,url:'',failed:true})}/>:<Skeleton role="status" aria-label={label} aria-hidden={false}/>;
}

export function OptionDetails({option,locale,t}: {option:Option;locale:'en'|'ar';t:Copy}) {
  if(option.kind==='color') return <div className="bo-color"><p>{option.details.color[locale]} · {option.details.finish[locale]}{option.details.coating&&<> · {t.coating}: {option.details.coating[locale]}</>}</p></div>;
  if(option.kind==='material') return <dl className="bo-details"><div><dt>{t.material}</dt><dd>{option.details.material[locale]}</dd></div><div><dt>{t.grade}</dt><dd><Verbatim>{option.details.grade}</Verbatim></dd></div><div><dt>{t.construction}</dt><dd>{t[option.details.construction]}</dd></div>{option.details.substrate&&<div><dt>{t.substrate}</dt><dd>{option.details.substrate[locale]}</dd></div>}{option.details.thickness_micrometers!==null&&<div><dt>{t.thickness}</dt><dd><Figure>{formatNumber(option.details.thickness_micrometers,locale)}</Figure></dd></div>}</dl>;
  if(option.kind==='dial') return <dl className="bo-details"><div><dt>{t.dial}</dt><dd>{option.details.dial[locale]}</dd></div><div><dt>{t.hands}</dt><dd>{option.details.hands[locale]}</dd></div><div><dt>{t.markers}</dt><dd>{option.details.markers[locale]}</dd></div><div><dt>{t.provenance}</dt><dd>{t[option.details.provenance]}</dd></div></dl>;
  // Engraving has its own text field and never reaches this list of details.
  if(option.kind!=='sophistication') return null;
  return <div className="bo-package">{(['interventions','exclusions','required_tests'] as const).map(key=><div key={key}><h3>{key==='required_tests'?t.tests:t[key]}</h3><ul>{option.details[key].map((entry,index)=><li key={index}>{entry[locale]}</li>)}</ul></div>)}{option.details.currency==='USD'&&Number.isSafeInteger(option.details.price_minor)&&option.details.price_minor>=0?<strong><Figure>{formatMoney(option.details.price_minor,'USD',locale)}</Figure></strong>:<p role="status">{t.unavailable}</p>}<p>{t.priceNote}</p></div>;
}
