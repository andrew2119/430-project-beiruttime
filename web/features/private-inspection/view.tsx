'use client';
import { labSignal } from '@/features/lab/signal';
import './styles.css';
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CircleAlert, CircleCheck, CircleX } from 'lucide-react';
import { Button, ButtonLink, Card, CardActions, CardHead, Checkbox, Facts, formatDateTime, formatMoney, formatNumber, Label, Segmented, State, StatusBadge, Textarea, type BadgeTone } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader, PageLoading } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { OperationsTabs } from '@/shell/foundation/operations-tabs';
import { useSession, useSessionState, refreshSession } from '@/features/identity/session';
import { watchSummary } from '@/features/buy-now/api';
import { usePageRead } from '@/lib/page-speed/read';
import { ApiError } from '@/lib/api/client';
import '@/features/orders/styles.css';
import { HandoverForm } from '@/features/orders/handover-form';
import { deliveryRead } from '@/features/orders/read';
import { copy } from './copy';
import { assignedRead, deriveResult, downloadEvidence, inspectionRead, inspectionWatchRead, MAX_FILE_BYTES, MAX_FILES, MEDIA_TYPES, onlyEvidenceAdded, outcomeRead, PERMISSION, sameWorkspace, submitInspection, uploadEvidence, type Assignment, type Command, type Receipt, type Verdict, type Workspace } from './api';

const items = ['identity','movement','case','provenance'] as const;
const VERDICT_ICONS = {passed:<CircleCheck/>,failed:<CircleX/>,inconclusive:<CircleAlert/>};
const tone:Record<Verdict,BadgeTone> = {passed:'success',failed:'error',inconclusive:'warning'};
const refusedWith = (error:unknown,...statuses:number[]) => error instanceof ApiError && statuses.includes(error.status);
/** A read that is no longer allowed closes the whole workspace. */
function useDenial(error:unknown,deny:()=>void) {
  useEffect(()=>{if (refusedWith(error,401,403)) deny();},[error,deny]);
}

export default function InspectionView() {
  const locale = useLocale(), t = copy[locale], session = useSession(), status = useSessionState();
  const operator = !!session?.principal.roles.includes('operator');
  return <PageFrame><PageHeader title={t.title} lead={t.intro} tabs={operator ? <OperationsTabs locale={locale} path="/operations/inspections"/> : undefined}/><PageBody>
    {!session ? status === 'restoring' ? <PageLoading label={t.loading}/> :
      <State title={status === 'unavailable' ? t.unavailable : t.signIn} body={status === 'unavailable' ? t.unavailableBody : t.signInBody}>
        {status === 'unavailable' ? <Button raised onClick={()=>{void refreshSession().catch(()=>{});}}>{t.retry}</Button> : <ButtonLink raised href={`/${locale}/account`}>{t.account}</ButtonLink>}
      </State>
    : !session.principal.permissions.includes(PERMISSION) ?
      <State kind="locked" title={t.denied} body={t.deniedBody}>{operator ? <ButtonLink raised href={`/${locale}/operations/verification`}>{t.openVerification}</ButtonLink> : <ButtonLink raised href={`/${locale}/watches`}>{t.browse}</ButtonLink>}</State>
    : <Inspections key={session.access_fingerprint} access={session.access_fingerprint}/>}
  </PageBody></PageFrame>;
}

function Inspections({access}:{access:string}) {
  const t = copy[useLocale()], cache = useQueryClient();
  const [offsets,setOffsets] = useState([0]), [chosen,setChosen] = useState<Assignment|null>(null), [denied,setDenied] = useState(false);
  const [receiving,setReceiving] = useState<Assignment|null>(null);
  const offset = offsets[offsets.length - 1];
  const deny = useCallback(()=>{setDenied(true);setChosen(null);setReceiving(null);setOffsets([0]);},[]);
  // Once refused, nothing private stays on the page or in memory: drafts leave with the screens, answers with this.
  useEffect(()=>{
    if (!denied) return;
    const filters = {predicate:(query:{queryKey:readonly unknown[]})=>['private-inspection.v1','order-delivery.v1'].includes(query.queryKey[2] as string)};
    void cache.cancelQueries(filters);cache.removeQueries(filters);
  },[denied,cache]);
  if (denied) return <State kind="locked" title={t.denied} body={t.deniedBody}><Button raised onClick={()=>setDenied(false)}>{t.retry}</Button></State>;
  return <div className="inspection-stack">{chosen ?
    <Assessment key={chosen.subject_id} access={access} item={chosen} back={()=>setChosen(null)} deny={deny}/> : receiving ? <>
      <Button className="inspection-back" raised variant="outline" size="sm" onClick={()=>setReceiving(null)}>{t.back}</Button>
      <h2><WatchName item={receiving}/></h2>
      <CustodyRecord key={receiving.subject_id} access={access} item={receiving} want="expert_receipt" deny={deny}/>
    </> :
    <AssignedList access={access} offset={offset} open={setChosen} receive={setReceiving} deny={deny}
      previous={offsets.length > 1 ? ()=>setOffsets(list=>list.slice(0,-1)) : undefined}
      next={value=>setOffsets(list=>[...list,value])}/>}
  </div>;
}

function Failed({error,retry}:{error:unknown;retry:()=>void}) {
  const t = copy[useLocale()];
  if (refusedWith(error,401,403)) return <State kind="locked" title={t.denied} body={t.deniedBody}/>;
  if (refusedWith(error,409)) return <State title={t.notReady} body={t.notReadyBody}><Button raised onClick={retry}>{t.retry}</Button></State>;
  return <State kind="error" title={t.unavailable} body={t.unavailableBody}><Button raised onClick={retry}>{t.retry}</Button></State>;
}

function WatchName({item}:{item:Assignment}) {
  const locale = useLocale(), listing = item.watch_title ? null : item.listing_id;
  const read = usePageRead(listing ? inspectionWatchRead(listing) : null);
  return <bdi>{item.watch_title || (listing && read.data ? watchSummary(read.data,locale).name : copy[locale].watch)}</bdi>;
}

export function AssignedList({access,offset,open,receive,deny,previous,next}:{access:string;offset:number;open:(item:Assignment)=>void;receive?:(item:Assignment)=>void;deny:()=>void;previous?:()=>void;next:(offset:number)=>void}) {
  const locale = useLocale(), t = copy[locale];
  const read = usePageRead(assignedRead(access,offset));
  useDenial(read.error,deny);
  const retry = ()=>{void read.refetch();};
  if (!read.data) return read.error ? <Failed error={read.error} retry={retry}/> : <PageLoading label={t.loading}/>;
  if (refusedWith(read.error,401,403)) return <Failed error={read.error} retry={retry}/>;
  const {items:rows,next_offset} = read.data;
  return <div className="inspection-stack" data-page-answer>
    {!!read.error && <Failed error={read.error} retry={retry}/>}
    {!rows.length && <State title={t.empty} body={t.emptyBody}/>}
    {rows.map(item=><Card key={item.subject_id} as="article" className="inspection-card">
      <CardHead title={<WatchName item={item}/>} status={item.state ? <StatusBadge tone={tone[item.state]}>{t[item.state]}</StatusBadge> : undefined}/>
      <Facts items={[
        {label:t.custody,value:t[item.custody_state]},
        {label:t.assigned,value:formatDateTime(item.assigned_at,locale)},
        {label:t.files,value:formatNumber(item.evidence_count,locale)},
        ...(item.state ? [] : [{label:t.result,value:t.noResult}]),
      ]}/>
      {item.custody_state === 'with_expert' ? <CardActions main={<Button raised onClick={()=>open(item)}>{t.open}</Button>}/> :
        <p>{item.custody_state === 'awaiting_handover' ? t.opensAfter : t.closed}</p>}
      {item.custody_state === 'awaiting_handover' && receive && <CardActions main={<Button raised onClick={()=>receive(item)}>{t.signReceipt}</Button>}/>}
    </Card>)}
    {(previous || next_offset !== null) && <div className="inspection-actions">
      {previous && <Button raised variant="outline" onClick={previous}>{t.previous}</Button>}
      {next_offset !== null && <Button raised variant="outline" onClick={()=>next(next_offset)}>{t.next}</Button>}
    </div>}
  </div>;
}

function Assessment({access,item,back,deny}:{access:string;item:Assignment;back:()=>void;deny:()=>void}) {
  const locale = useLocale(), t = copy[locale];
  const read = usePageRead(inspectionRead(access,item.subject_id));
  useDenial(read.error,deny);
  const [saved,setSaved] = useState<Receipt>(), [again,setAgain] = useState(false), [frozen,setFrozen] = useState(false);
  const retry = ()=>{void read.refetch();};
  const lost = refusedWith(read.error,401,403);
  const data = read.data;
  const recorded = data?.current_state ?? null;
  const form = !!data && (!recorded || (again && recorded !== 'failed'));
  return <>
    <Button className="inspection-back" raised variant="outline" size="sm" onClick={back} disabled={frozen}>{t.back}</Button>
    <h2><WatchName item={item}/></h2>
    {lost ? <State kind="locked" title={t.denied} body={t.deniedBody}/> : <>
      {!!read.error && <Failed error={read.error} retry={retry}/>}
      {!data && !read.error && <PageLoading label={t.loading}/>}
      {saved && <State live title={t.saved}/>}
      {data && recorded && <OutcomeCard access={access} subject={data.subject_id} revision={data.expected_revision} state={recorded} deny={deny}/>}
      {data && !recorded && data.expected_revision > 0 && <p role="status">{t.earlier}</p>}
      {data && recorded === 'passed' && !again && <CustodyRecord access={access} item={item} want="expert_handover" deny={deny}/>}
      {data && recorded && recorded !== 'failed' && !again && <div className="inspection-actions"><Button raised variant="outline" onClick={()=>{setSaved(undefined);setAgain(true);}}>{t.newResult}</Button></div>}
      {data && <EvidenceCard access={access} workspace={data} canUpload={form && !frozen && !read.error} changed={retry} deny={deny}/>}
      {data && form && <InspectionForm access={access} workspace={data} available={!read.error && !read.isFetching} refresh={retry} deny={deny} freeze={setFrozen}
        done={receipt=>{labSignal('inspection-recorded');setSaved(receipt);setAgain(false);setFrozen(false);retry();}}/>}
    </>}
  </>;
}

/** The one custody record the expert makes here, offered only when the order says it is theirs to make now. */
export function CustodyRecord({access,item,want,deny}:{access:string;item:Assignment;want:'expert_receipt'|'expert_handover';deny:()=>void}) {
  const t = copy[useLocale()];
  const read = usePageRead(deliveryRead(access,item.order_id,''));
  useDenial(read.error,deny);
  const retry = ()=>{void read.refetch();};
  const current = read.data;
  if (!current) return read.error ? <Failed error={read.error} retry={retry}/> : <PageLoading label={t.loading}/>;
  if (current.action === want) return <HandoverForm key={want} scope={access} organization="" current={current} kind={want} refresh={retry}/>;
  const done = want === 'expert_receipt' ? current.state === 'with_expert' : ['handed_to_buyer','received'].includes(current.state);
  return <State live title={current.state === 'held' ? t.problemRecorded : done ? (want === 'expert_receipt' ? t.receiptRecorded : t.handedOver) : t.nothingToRecord}/>;
}

export function OutcomeCard({access,subject,revision,state,deny}:{access:string;subject:string;revision:number;state:Verdict;deny:()=>void}) {
  const locale = useLocale(), t = copy[locale];
  const read = usePageRead(outcomeRead(access,subject,revision,state));
  useDenial(read.error,deny);
  const found = refusedWith(read.error,401,403) ? undefined : read.data;
  return <Card as="section" className="inspection-card">
    <CardHead title={t.outcomeTitle} status={<StatusBadge tone={tone[state]}>{t[state]}</StatusBadge>}/>
    {found ? <Facts items={[
      {label:t.recorded,value:formatDateTime(found.recorded_at,locale)},
      {label:t.handover,value:found.buyer_handover_blocked ? t.held : t.notHeld},
      {label:t.payout,value:found.seller_payout_blocked ? t.held : t.notHeld},
      ...(found.buyer_watch_price_refund_ready ? [{label:t.refund,value:formatMoney(found.refundable_watch_price_minor,found.currency,locale)}] : []),
      ...(found.seller_charge_required ? [{label:t.charge,value:formatMoney(found.charge_amount_minor,found.currency,locale)}] : []),
      ...(found.state === 'passed' ? [] : [{label:t.return,value:!found.return_blocked ? t.returnReady :
        found.pending_reason === 'collection_or_custody_pending' ? t.returnPending : t.returnWaiting}]),
      ...(found.next_review_at ? [{label:t.review,value:formatDateTime(found.next_review_at,locale)}] : []),
    ]}/> : read.error ? <><p role="alert">{t.outcomeUnavailable}</p><div className="inspection-actions"><Button raised variant="outline" onClick={()=>{void read.refetch();}}>{t.retry}</Button></div></> :
      <p role="status">{t.loading}</p>}
  </Card>;
}

function uploadProblem(error:unknown,t:typeof copy['en']|typeof copy['ar']) {
  if (refusedWith(error,413)) return t.fileSize;
  if (refusedWith(error,422)) return t.fileRefused;
  if (error instanceof ApiError && error.code === 'evidence_limit') return t.fileLimit;
  if (refusedWith(error,409)) return t.stale;
  return t.fileUnconfirmed;
}

function EvidenceCard({access,workspace,canUpload,changed,deny}:{access:string;workspace:Workspace;canUpload:boolean;changed:()=>void;deny:()=>void}) {
  const locale = useLocale(), t = copy[locale], id = useId();
  const input = useRef<HTMLInputElement>(null), busy = useRef(false);
  const [file,setFile] = useState<File|null>(null), [pending,setPending] = useState(false), [notice,setNotice] = useState<{text:string;failed:boolean}>();
  const refs = workspace.evidence_refs;
  async function upload(event:FormEvent) {
    event.preventDefault();
    if (!file || busy.current || !canUpload) return;
    if (!(MEDIA_TYPES as readonly string[]).includes(file.type)) {setNotice({text:t.fileType,failed:true});return;}
    if (file.size < 1 || file.size > MAX_FILE_BYTES) {setNotice({text:file.size ? t.fileSize : t.fileRefused,failed:true});return;}
    busy.current = true;setPending(true);setNotice(undefined);
    try {
      await uploadEvidence(access,workspace.subject_id,file);
      setFile(null);if (input.current) input.current.value = '';
      setNotice({text:t.uploaded,failed:false});changed();
    } catch (error) {
      if (refusedWith(error,401,403)) deny();
      else setNotice({text:uploadProblem(error,t),failed:true});
    } finally {busy.current = false;setPending(false);}
  }
  async function download(reference:string,number:number) {
    setNotice(undefined);
    try {
      const blob = await downloadEvidence(access,workspace.subject_id,reference);
      const url = URL.createObjectURL(blob), anchor = document.createElement('a');
      const extension = blob.type === 'application/pdf' ? 'pdf' : blob.type === 'image/png' ? 'png' : 'jpg';
      anchor.href = url;anchor.download = `inspection-evidence-${number}.${extension}`;anchor.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    } catch (error) {
      if (refusedWith(error,401,403)) deny();
      else setNotice({text:t.downloadFailed,failed:true});
    }
  }
  return <Card as="section" className="inspection-card">
    <CardHead title={t.evidenceTitle} count={formatNumber(refs.length,locale)} description={t.evidenceHint}/>
    {refs.length ? <ul className="inspection-rows">{refs.map((reference,index)=>{
      const number = formatNumber(index + 1,locale);
      return <li key={reference} className="inspection-row"><span>{t.fileNumber.replace('{number}',number)}</span>
        <Button raised variant="outline" size="sm" onClick={()=>{void download(reference,index + 1);}}>{t.download.replace('{number}',number)}</Button></li>;
    })}</ul> : <p>{t.noFiles}</p>}
    {canUpload && refs.length < MAX_FILES && <form className="inspection-file" onSubmit={event=>{void upload(event);}} aria-busy={pending}>
      <Label htmlFor={id}>{t.file}</Label>
      <input ref={input} id={id} className="bt-sr-only" type="file" tabIndex={-1} accept={MEDIA_TYPES.join(',')} disabled={pending} onChange={event=>{setFile(event.target.files?.[0] ?? null);setNotice(undefined);}}/>
      <div className="inspection-pick">
        <Button raised variant="outline" size="sm" disabled={pending} onClick={()=>input.current?.click()}>{t.chooseFile}</Button>
        <span dir="auto">{file ? file.name : t.noFile}</span>
      </div>
      <Button type="submit" raised variant="outline" disabled={!file || pending}>{pending ? t.uploading : t.upload}</Button>
    </form>}
    {notice && <p role={notice.failed ? 'alert' : 'status'}>{notice.text}</p>}
  </Card>;
}

export function InspectionForm({access,workspace,available,refresh,deny,freeze,done}:{access:string;workspace:Workspace;available:boolean;refresh:()=>void;deny:()=>void;freeze:(frozen:boolean)=>void;done:(receipt:Receipt)=>void}) {
  const locale = useLocale(), t = copy[locale];
  const [checks,setChecks] = useState<Verdict[]>(items.map(()=>'inconclusive'));
  const [reason,setReason] = useState(''), [confirmed,setConfirmed] = useState(false);
  const [pending,setPending] = useState(false), [error,setError] = useState<unknown>();
  const [operation,setOperation] = useState<Command|null>(null);
  const [reviewed,setReviewed] = useState(workspace);
  // Evidence the expert just added joins the review; they confirm it again.
  if (!operation && onlyEvidenceAdded(reviewed,workspace)) {setReviewed(workspace);setConfirmed(false);}
  const changed = !sameWorkspace(reviewed,workspace);
  const busy = useRef(false);
  const definitive = refusedWith(error,400,409,413,422);
  const locked = !!operation || changed;
  async function send() {
    if (busy.current || (!operation && (!available || changed))) return;
    const {current_state:_current,...binding} = reviewed;
    void _current;
    const payload = operation ?? {...binding,operation_id:crypto.randomUUID(),checklist:items.map((item,index)=>({item,verdict:checks[index]})),result:deriveResult(checks),reason};
    setOperation(payload);freeze(true);
    busy.current = true;setPending(true);setError(undefined);
    try {done(await submitInspection(access,payload));}
    catch (failure) {
      if (refusedWith(failure,401,403)) {freeze(false);deny();return;}
      if (refusedWith(failure,400,409,413,422)) freeze(false);
      setError(failure);
    }
    finally {busy.current = false;setPending(false);}
  }
  const result = deriveResult(checks);
  return <Card as="section" className="inspection-card">
    <CardHead title={t.checksTitle} description={t.caution}/>
    <form className="inspection-form" onSubmit={event=>{event.preventDefault();void send();}} aria-busy={pending}>
      {changed && !operation && <State title={t.changed}><Button raised type="button" disabled={!available} onClick={()=>{setReviewed(workspace);setChecks(items.map(()=>'inconclusive'));setReason('');setConfirmed(false);}}>{t.reviewAgain}</Button></State>}
      {items.map((item,index)=><div key={item} className="inspection-check">
        <p>{t[item]}</p>
        <Segmented locale={locale} label={t[item]} value={checks[index]} disabled={locked} options={(Object.keys(VERDICT_ICONS) as Verdict[]).map(value=>({value,label:t[value],icon:VERDICT_ICONS[value]}))}
          onValueChange={value=>setChecks(previous=>previous.map((entry,position)=>position === index ? value as Verdict : entry))}/>
      </div>)}
      <p className="inspection-actions"><span>{t.overall}</span><StatusBadge tone={tone[result]}>{t[result]}</StatusBadge></p>
      <Textarea label={t.reason} value={reason} onValueChange={value=>setReason(value.slice(0,2000))} required disabled={locked}/>
      <Checkbox label={t.confirm} checked={confirmed} onCheckedChange={setConfirmed} disabled={locked || !reviewed.evidence_refs.length}/>
      {!reviewed.evidence_refs.length && <p role="status">{t.missing}</p>}
      {(pending || !!error) && <p role={error ? 'alert' : 'status'}>{definitive ? t.stale : t.pending}</p>}
      <div className="inspection-actions">{definitive ?
        <Button raised type="button" onClick={()=>{setOperation(null);setError(undefined);refresh();}}>{t.refresh}</Button> :
        <Button raised type="submit" disabled={pending || (!operation && (!available || changed || !reason.trim() || !confirmed || !reviewed.evidence_refs.length))}>{error ? t.retryAction : t.submit}</Button>}
      </div>
    </form>
  </Card>;
}
