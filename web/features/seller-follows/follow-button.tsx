'use client';
import { useRef, useState } from 'react';
import { Button, Switch } from '@beirut-time/ui/foundation';
import type { Follow, FollowCommand, Receipt } from '@contracts/contracts-comms/seller-follows';
import type { Session } from '@contracts/contracts-identity/accounts';
import { authenticatedRequest } from '@/features/identity/session';
import { usePageRead } from '@/lib/page-speed/read';
import { ApiError } from '@/lib/api/client';
import type { Locale } from '@/lib/i18n';
import { base, followRead } from './reads';
import { copy } from './copy';

/** Follow or unfollow one seller, with the new listing alerts switch while following. */
export function FollowButton({sellerId,session,locale}:{sellerId:string;session:Session;locale:Locale}) {
  const t=copy[locale],scope=session.access_fingerprint;
  const read=usePageRead(followRead(scope,sellerId));
  const [pending,setPending]=useState<FollowCommand|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState<'pending'|'conflict'|'slotError'|null>(null);
  const flight=useRef(false);
  async function send(command:FollowCommand) {
    if(flight.current)return;
    flight.current=true;setBusy(true);setPending(command);setMessage(null);
    try {
      await authenticatedRequest<Receipt>(base,{method:'PUT',accessFingerprint:scope,headers:{'Content-Type':'application/json'},body:JSON.stringify(command)});
      await read.refetch();setPending(null);
    } catch(error) {
      if(error instanceof ApiError && [401,403,404,409,422].includes(error.status)) {setPending(null);setMessage(error.status===409?'conflict':'slotError');if(error.status===409)void read.refetch();}
      else setMessage('pending');
    } finally {flight.current=false;setBusy(false);}
  }
  function change(row:Follow,following:boolean,alerts:boolean) {
    if(pending||flight.current)return;
    void send({schema_version:'seller-follows.v1',operation_id:crypto.randomUUID(),actor_id:session.principal.actor.subject_id,organization_id:null,seller_id:sellerId,expected_revision:row.revision,following,alerts_enabled:alerts});
  }
  const row=read.isError?undefined:read.data;
  const locked=busy||!!pending||!row;
  return <>
    <Button raised variant={row?.following?'outline':'default'} disabled={locked} aria-busy={busy||undefined} onClick={()=>{if(row)change(row,!row.following,false);}}>{row?.following?t.unfollow:t.follow}</Button>
    {row?.following && <Switch label={t.alerts} checked={row.alerts_enabled} disabled={locked} onCheckedChange={enabled=>change(row,true,enabled)}/>}
    {message && <p className="bt-description" role="status">{t[message]}</p>}
    {read.isError && <p className="bt-description" role="status">{t.slotError}</p>}
    {pending && !busy && <Button raised variant="outline" onClick={()=>void send(pending)}>{t.retry}</Button>}
  </>;
}
