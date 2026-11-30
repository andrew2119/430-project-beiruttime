'use client';
import { useRef, useState } from 'react';
import { Button, ButtonLink, Card, State, RowSkeleton, Textarea } from '@beirut-time/ui/foundation';
import { authenticatedRequest } from '@/features/identity/session';
import { ApiError } from '@/lib/api/client';
import { useLocale } from '@/shell/locale-context';
import type { ActionCommand, ActionRecord } from '@contracts/contracts-comms/seller-workspace';
import { useScopedRead } from './reads';
import { copy } from './copy';
import { pendingKey, readPending, retainPending, settlePending } from './pending-command';

const uuid = (value:string)=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
export function recordAddress(section:string,id:string,revision:string,organization:string|null) {
  if (!['bids','offers','questions'].includes(section) || !uuid(id) || !/^[1-9]\d{0,15}$/.test(revision) || !Number.isSafeInteger(Number(revision))) return null;
  const params = new URLSearchParams({expected_revision:revision});
  if (organization) params.set('organization_id',organization);
  return `/api/web/v1/communications/v2/seller/workspace/records/${section}/${id}?${params}`;
}
export const boundedNote = (value:string)=>Array.from(value).slice(0,2000).join('');
export default function RecordAction({fingerprint,organization,section,recordId,revision}:{fingerprint:string;organization:string|null;section:string;recordId:string;revision:string}) {
  const key=pendingKey(organization,section,recordId);
  const retained=readPending(fingerprint,key);
  const locale=useLocale(),t=copy[locale],address=retained?.address??recordAddress(section,recordId,revision,organization);
  const query=useScopedRead<ActionRecord>(address ? fingerprint : null,address??'');
  const [text,setText]=useState(''),[busy,setBusy]=useState(false),[result,setResult]=useState<ActionRecord|null>(null),[error,setError]=useState<unknown>(null);
  const [command,setCommand]=useState<ActionCommand|null>(retained?.command??null);
  const sending=useRef(false);
  const denied=[query.error,error].some(value=>value instanceof ApiError && [401,403].includes(value.status));
  const stale=(error instanceof ApiError && error.status===409) || (!result && query.error instanceof ApiError && query.error.status===409);
  const rejected=error instanceof ApiError && [404,409,422].includes(error.status);
  const waiting=!result || result.row.state==='pending' || result.row.state==='held';
  const data=denied || stale || rejected ? undefined : result??query.data;
  const back=`/${locale}/seller/dashboard${organization?`?organization_id=${encodeURIComponent(organization)}`:''}`;
  async function send(action:'reply'|'decline') {
    if (!address || denied || (!command && (!data || stale || rejected)) || sending.current) return;
    sending.current=true;
    const submitted = command ?? {operation_id:crypto.randomUUID(),expected_revision:data!.row.revision,watch_id:data!.row.watch_id,action,text};
    setBusy(true);setError(null);
    try {
      retainPending(fingerprint,key,{address,command:submitted});
      setCommand(submitted);
      const response=await authenticatedRequest<ActionRecord>(address,{method:'POST',accessFingerprint:fingerprint,headers:{'Content-Type':'application/json'},body:JSON.stringify(submitted)});
      setResult(response);
      if (response.row.state!=='pending' && response.row.state!=='held') settlePending(fingerprint,key);
    } catch (failure) {
      if (failure instanceof ApiError && [401,403,404,409,422].includes(failure.status)) {
        settlePending(fingerprint,key);
        setCommand(null);
        setResult(null);
      }
      setError(failure);
    } finally {sending.current=false;setBusy(false);}
  }
  return <Card><h2 className="bt-heading">{t.record}</h2><ButtonLink href={back}>{t.back}</ButtonLink>
    {address && !denied && command && waiting && <State kind="error" title={t.pending} body={t.actionError}><p>{t.reference}: <bdi>{command.operation_id}</bdi></p><Button busy={busy} onClick={()=>void send(command.action)}>{t.retry}</Button></State>}
    {!address || denied ? <State kind="error" title={t.denied} body={t.deniedBody}/> : stale || rejected ? <State kind="error" title={t.unavailable} body={t.stale}/> : <>
      {query.isError && !result && <State kind="error" title={t.unavailable} body={t.recovery}><Button onClick={()=>void query.refetch()}>{t.retry}</Button></State>}
      {!data && !query.isError && <RowSkeleton/>}
      {data && <><h3 className="bt-heading">{data.row.title}</h3><p>{t[data.row.state]}</p>{data.row.is_demo && <p className="bt-caption">{t.sample}</p>}
        {data.row.operation_id && <p>{t.reference}: <bdi>{data.row.operation_id}</bdi></p>}
        {data.row.pending_reason && <p>{t[data.row.pending_reason]}</p>}
        {data.row.next_actor && <p>{t.responsible}: <bdi>{data.row.next_actor}</bdi></p>}
        {data.row.next_review_at && <p>{t.review}: <time dateTime={data.row.next_review_at}>{new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Beirut',numberingSystem:locale==='ar'?'arab':'latn'}).format(new Date(data.row.next_review_at))}</time></p>}
        {result && <p role="status">{result.row.state==='pending'||result.row.state==='held'?t.pendingBody:t.settled}</p>}
        {data.row.state==='ready' && !result && !query.isError && <><Textarea id="workspace-record-note" label={t.note} value={text} disabled={!!command} onValueChange={value=>setText(boundedNote(value))}/>
          {data.actions.map(action=><Button key={action} busy={busy} disabled={!text.trim() || query.isFetching || (!!command && command.action!==action)} onClick={()=>void send(action)}>{command?t.retry:t[action]}</Button>)}
        </>}
        {section==='bids' && <State title={t.unavailable} body={t.bidDestinationUnavailable}/>}
      </>}
      {!!error && !command && <State kind="error" title={t.unavailable} body={t.stale}/>}
    </>}
  </Card>;
}
