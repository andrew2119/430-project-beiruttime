'use client';
import { useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Button, ButtonLink, Card, Select, State, Textarea, formatNumber } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader, PageLoading } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { businessLabel } from '@/shell/business-name';
import { authenticatedRequest, refreshSession, signInHref, useSession, useSessionState } from '@/features/identity/session';
import { usePageRead } from '@/lib/page-speed/read';
import type { ImportResult } from '@contracts/contracts-catalog/dealer-import';
import { copy } from './copy';
import { ApiError } from '@/lib/api/client';
import { businessNamesRead } from '../authorized-work/read';
import { recovery } from './recovery';

const HEADINGS='brand,model,reference,year,condition,location,price_usd,serial';
const EXAMPLE=HEADINGS+'\nSample,Field Automatic,S-100,2019,Good,Beirut,420.00,SN-0001';

export function DealerImport() {
 const locale=useLocale(),t=copy[locale],router=useRouter();
 const session=useSession(),state=useSessionState(),asked=useSearchParams().get('organization_id') ?? '';
 // Only the dealer businesses this person belongs to, and a linked one only when it is one of them.
 const businesses=session?.principal.organization_grants.filter(grant=>grant.roles.includes('dealer')).map(grant=>grant.organization_id) ?? [];
 const organization=businesses.includes(asked)?asked:businesses.length===1?businesses[0]:'';
 const names=usePageRead(businesses.length?businessNamesRead(businesses.join(',')):null);
 // A business goes by its public name, or by its place in the list; its reference is never shown.
 const name=(id:string)=>{const found=names.data?.[id];return found?businessLabel(found,locale):`${t.business} ${formatNumber(businesses.indexOf(id)+1,locale)}`;};
 const returnTo='/seller/import'+(asked?'?organization_id='+encodeURIComponent(asked):'');
 return <PageFrame><PageHeader title={t.title} lead={t.intro}/><PageBody>
 {!session
  ? state==='restoring'?<PageLoading label={t.checking}/>
   :state==='unavailable'?<State kind="error" title={t.unavailableTitle} body={t.unavailableBody}><Button raised onClick={()=>void refreshSession().catch(()=>{})}>{t.retry}</Button></State>
   :<State title={t.signInTitle} body={t.signInBody}><ButtonLink raised href={signInHref(returnTo,locale)}>{t.signIn}</ButtonLink></State>
  : !businesses.length?<State title={t.dealersTitle} body={t.dealersBody}><ButtonLink raised href={`/${locale}/business`}>{t.businesses}</ButtonLink></State>
  : <>
   {businesses.length>1
    ?<Select label={t.business} messages={t.select} value={organization} options={businesses.map(id=>({value:id,label:name(id)}))} onValueChange={id=>router.push(`/${locale}/seller/import?organization_id=${encodeURIComponent(id)}`)}/>
    :<p>{t.business}: <strong>{name(organization)}</strong></p>}
   {organization?<ImportForm key={session.access_fingerprint+':'+organization} fingerprint={session.access_fingerprint} organization={organization}/>
    :<State title={t.choose} body={t.chooseBody}/>}
  </>}
 </PageBody></PageFrame>;
}
export function ImportForm({fingerprint,organization}:{fingerprint:string;organization:string}) {
 const locale=useLocale(),t=copy[locale];
 const [text,setText]=useState(''),[operation,setOperation]=useState(''),[answer,setAnswer]=useState<ImportResult|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState<'error'|'limit'|'denied'|null>(null),[offset,setOffset]=useState(0);
 const flight=useRef(false);
 const root='/api/web/v1/catalog/v1/seller/imports', scope='?organization_id='+encodeURIComponent(organization);
 async function submit(nextOffset?:number) {
  if(flight.current)return;
  if(new TextEncoder().encode(text).length>1000000){setError('limit');return;}
  flight.current=true;setBusy(true);setError(null);
  const key=operation||crypto.randomUUID();setOperation(key);
  try {
   const result=await authenticatedRequest<ImportResult>(nextOffset===undefined?root+scope:root+'/'+encodeURIComponent(key)+scope+'&offset='+nextOffset,{accessFingerprint:fingerprint,...(nextOffset===undefined?{method:'POST',headers:{'Content-Type':'text/csv','Idempotency-Key':key,'If-Match':'0'},body:text}:{})});
   setAnswer(result);setOffset(result.offset);
  }catch(cause){
   const status=cause instanceof ApiError?cause.status:undefined,action=recovery(status);
   if(action==='clear'){setAnswer(null);setText('');setOperation('');setOffset(0);}
   if(action==='correct'){setOperation('');}
   setError(action==='clear'?'denied':status===413?'limit':'error');
  }finally{flight.current=false;setBusy(false);}
 }
 const listings=`/${locale}/seller/listings${scope}`;
 if(answer)return <>
  <State title={t.registration} body={t.registrationBody}><ButtonLink raised href={listings}>{t.listings}</ButtonLink></State>
  <p className="bt-text">{t.total}: {formatNumber(answer.total,locale)}</p>
  {error&&<State kind="error" title={t.errorTitle} body={t.pending}/>}
  {answer.items.map(row=><Card key={row.row} className="bt-import-row"><h2 className="bt-heading">{t.row} {formatNumber(row.row,locale)}</h2><p className="bt-text">{t[row.state]}</p>{row.listing_id&&<ButtonLink raised variant="outline" href={`/${locale}/seller/listings/${encodeURIComponent(row.listing_id)}${scope}`}>{t.open}</ButtonLink>}</Card>)}
  {answer.total>50&&<><Button raised variant="outline" disabled={busy||offset===0} onClick={()=>void submit(offset-50)}>{t.previous}</Button><Button raised variant="outline" disabled={busy||offset+50>=answer.total} onClick={()=>void submit(offset+50)}>{t.next}</Button></>}
  <Button raised variant="outline" disabled={busy} onClick={()=>{setAnswer(null);setOperation('');setText('');setError(null);setOffset(0);}}>{t.reset}</Button>
 </>;
 return <>
  <Textarea dir="ltr" label={t.table} hint={t.help} placeholder={EXAMPLE} value={text} onValueChange={value=>{setText(value);setError(null);}} readOnly={!!operation} rows={10}/>
  {!operation&&<Button raised disabled={!text.trim()} busy={busy} onClick={()=>void submit()}>{t.send}</Button>}
  {operation?<State kind={error?'error':'loading'} title={error?t.errorTitle:t.pendingTitle} body={t.pending}><Button raised disabled={busy} onClick={()=>void submit()}>{t.retry}</Button></State>
   :error?<State kind="error" title={t.errorTitle} body={t[error]}/>
   :<State title={t.empty} body={t.emptyBody}/>}
 </>;
}
