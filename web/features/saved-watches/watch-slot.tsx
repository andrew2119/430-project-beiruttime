'use client';
import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bookmark } from 'lucide-react';
import { Button, ButtonLink, Card, CardHead, StatusChip } from '@beirut-time/ui/foundation';
import type { SaveCommand, SavedRecord } from '@contracts/contracts-comms/saved-watches';
import type { Session } from '@contracts/contracts-identity/accounts';
import { authenticatedRequest, signInHref, useSession, useSessionState } from '@/features/identity/session';
import { discoveryApi } from '@/features/discovery/api';
import { FollowButton } from '@/features/seller-follows/follow-button';
import { usePageRead } from '@/lib/page-speed/read';
import { ApiError } from '@/lib/api/client';
import type { SlotContext } from '@/registry-types';
import { savedBase, savedRecordRead } from './read';
import { copy } from './copy';

type Locale = 'en'|'ar';

function Keep({watch,session,locale}:{watch:string;session:Session;locale:Locale}) {
  const c=copy[locale],access=session.access_fingerprint;
  const read=usePageRead(savedRecordRead(access,watch));
  // The watch page's own cached answer names the seller; this card never asks for it again.
  const listing=useQuery({queryKey:['discovery','public','watch',watch],queryFn:({signal})=>discoveryApi.detail(watch,signal),enabled:false});
  const seller=listing.data?.seller.id;
  const [pending,setPending]=useState<SaveCommand|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState<'pending'|'stale'|'slotError'|null>(null);
  const flight=useRef(false);
  async function send(command:SaveCommand) {
    if(flight.current)return;
    flight.current=true;setBusy(true);setPending(command);setMessage(null);
    try {
      await authenticatedRequest(`${savedBase}/${encodeURIComponent(watch)}`,{method:'PUT',accessFingerprint:access,headers:{'Content-Type':'application/json'},body:JSON.stringify(command)});
      await read.refetch();setPending(null);
    } catch(error) {
      if(error instanceof ApiError && [400,401,403,409,422].includes(error.status)) {setPending(null);setMessage(error.status===409?'stale':'slotError');if(error.status===409)void read.refetch();}
      else setMessage('pending');
    } finally {flight.current=false;setBusy(false);}
  }
  // A first save asks for no alerts; the buyer chooses them on the saved list.
  function toggle(record:SavedRecord) {
    if(pending||flight.current)return;
    void send({schema_version:'communications.saved-watches.v1',operation_id:crypto.randomUUID(),expected_revision:record.revision,saved:!record.saved,alerts:[]});
  }
  const record=read.isError?undefined:read.data;
  return <>
    {record?.saved && <p className="saved-line"><StatusChip hue="green">{c.isSaved}</StatusChip></p>}
    <div className="saved-actions">
      <Button raised variant={record?.saved?'outline':'default'} disabled={busy||!!pending||!record} aria-busy={busy||undefined} onClick={()=>{if(record)toggle(record);}}>{record?.saved?c.unsave:c.save}</Button>
      {seller && <FollowButton key={seller} sellerId={seller} session={session} locale={locale}/>}
      <ButtonLink raised variant="outline" href={`/${locale}/saved`}>{c.viewSaved}</ButtonLink>
    </div>
    {message && <p className="bt-description" role="status">{message==='stale'?c.staleBody:message==='pending'?c.pending:c.slotError}</p>}
    {read.isError && <p className="bt-description" role="status">{c.slotError}</p>}
    {pending && !busy && <div className="saved-actions"><Button raised variant="outline" onClick={()=>void send(pending)}>{c.retry}</Button></div>}
  </>;
}

/** Save the watch and follow its seller, on the watch page. */
export default function WatchSaveSlot({locale,resourceId}:SlotContext) {
  const session=useSession(),state=useSessionState(),c=copy[locale];
  if(!session && state==='restoring') return null;
  // Private lists belong to a personal buyer; a business or staff session gets no card.
  if(!resourceId) return null;
  if(session && !(session.principal.actor.organization_id===null && session.principal.roles.includes('buyer'))) return null;
  return <Card as="section" className="saved-item">
    <CardHead title={c.slotTitle} icon={Bookmark} description={session?c.slotBody:c.slotSignInBody}/>
    {session?<Keep key={session.access_fingerprint} watch={resourceId} session={session} locale={locale}/>
      :<div className="saved-actions"><ButtonLink raised href={signInHref(`/watches/${encodeURIComponent(resourceId)}`,locale)}>{c.slotSignIn}</ButtonLink></div>}
  </Card>;
}
