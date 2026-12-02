'use client';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Button, Card, CardHead, Checkbox, Facts, Input, State, formatDateTime, formatNumber } from '@beirut-time/ui/foundation';
import { authenticatedRequest } from './session';
import { ApiError } from '@/lib/api/client';
import { ErrorNotice, useIdentityCopy } from './shared';

// The owner's view of one listing's private possession review.
export type PossessionStep = {
  listing_id:string; watch_id:string; listing_revision:number; state:string; revision:number;
  assignment_revision:number; expires_at:string|null; submitted_at:string|null; reason:string|null;
  pending_reason:string|null; next_actor:string|null; next_review_at:string|null;
  can_issue:boolean; can_submit:boolean;
};
type Code = { challenge_id:string; code:string; revision:number };
// Base64 grows the photo by a third and the whole JSON body must stay within 1 MiB.
export const POSSESSION_PHOTO_MAX = 750 * 1024;
export const possessionPath = (listing:string) => `/api/web/v1/identity/v1/listing-reviews/${encodeURIComponent(listing)}`;
const codeKey = (listing:string) => `beirut-time.possession-code:${listing}`;
// The copy that describes each review state the server reports.
const proofCopy = new Map<string, keyof ReturnType<typeof useIdentityCopy>['t']>([
  ['issued','proof_issued'],['pending','proof_pending'],['expired','proof_expired'],['stale','proof_stale'],
  ['approved','proof_approved'],['correction','proof_correction'],['rejected','proof_rejected'],['suspended','proof_suspended'],
]);
const linkedListing = (value:string|null|undefined) => { const listing = value?.trim() ?? ''; return /^[A-Za-z0-9-]{1,64}$/.test(listing) ? listing : ''; };

function storedCode(listing:string):Code|null {
  try {
    const value = JSON.parse(sessionStorage.getItem(codeKey(listing)) ?? 'null') as Code|null;
    return value && typeof value.challenge_id==='string' && typeof value.code==='string' && typeof value.revision==='number' ? value : null;
  } catch { return null; }
}
function storeCode(listing:string, value:Code|null) {
  try { if(value) sessionStorage.setItem(codeKey(listing),JSON.stringify(value)); else sessionStorage.removeItem(codeKey(listing)); } catch { /* the code then lives only on this page */ }
}

export function PossessionForm({ fingerprint }: { fingerprint:string }) {
  const {t,locale} = useIdentityCopy();
  // The publish step links here with its listing filled in.
  const linked = linkedListing(useSearchParams()?.get('listing'));
  const [listing,setListing] = useState(linked);
  const [step,setStep] = useState<PossessionStep|null>(null);
  const [code,setCode] = useState<Code|null>(null);
  const [pending,setPending] = useState(!!linked);
  const [safe,setSafe] = useState(false);
  const [synthetic,setSynthetic] = useState(false);
  const [retryKind,setRetryKind] = useState<string|null>(null);
  const [error,setError] = useState<unknown>(null);
  const operation = useRef<{body:string;key:string;kind:string;listing:string}|null>(null);
  const file = useRef<HTMLInputElement>(null);
  const fetchStep = (target:string) => authenticatedRequest<PossessionStep>(possessionPath(target),{accessFingerprint:fingerprint});
  function show(target:string, value:PossessionStep) {
    const kept = value.can_submit ? storedCode(target) : null;
    if(!kept) storeCode(target,null);
    setStep(value);setCode(kept && kept.revision===value.revision ? kept : null);
  }
  async function read(target:string) { show(target, await fetchStep(target)); }
  async function run(kind:'read'|'issue'|'submit', target=listing) {
    if(pending || !target) return;
    setPending(true);setError(null);
    try {
      let body = '';
      if(operation.current && kind!=='read') {
        if(operation.current.kind!==kind) return;
        body=operation.current.body;
      } else if(kind==='submit') {
        const photo = file.current?.files?.[0];
        if(!photo || photo.size>POSSESSION_PHOTO_MAX || !safe || !synthetic || !code || !step) throw new ApiError(422,'invalid_photo','');
        const bytes = new Uint8Array(await photo.arrayBuffer());
        let binary = ''; for(const byte of bytes) binary += String.fromCharCode(byte);
        body = JSON.stringify({revision:step.revision,challenge_id:code.challenge_id,code:code.code,photo_base64:btoa(binary)});
      } else if(kind==='issue') body = JSON.stringify({revision:step?.revision??0});
      if(kind==='read') { await read(target); return; }
      if(!operation.current) { operation.current={body,key:crypto.randomUUID(),kind,listing:target}; setRetryKind(kind); }
      const result = await authenticatedRequest<{revision:number;state:string;challenge_id?:string;code?:string}>(
        `${possessionPath(operation.current.listing)}/${kind==='issue'?'challenges':'submissions'}`,
        {accessFingerprint:fingerprint,method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':operation.current.key},body});
      const done = operation.current.listing;
      operation.current=null;setRetryKind(null);
      if(kind==='issue' && result.challenge_id && result.code) {
        const issued = {challenge_id:result.challenge_id,code:result.code,revision:result.revision};
        storeCode(done,issued);setCode(issued);
      }
      if(kind==='submit') { storeCode(done,null);setCode(null);if(file.current) file.current.value=''; }
      await read(done);
    } catch(failure) {
      if(kind!=='read' && failure instanceof ApiError && failure.status>=400 && failure.status<500 && ![408,429].includes(failure.status)) {operation.current=null;setRetryKind(null);}
      if(failure instanceof ApiError && [401,403].includes(failure.status)) {
        operation.current=null;setRetryKind(null);
        setStep(null);setCode(null);setSafe(false);setSynthetic(false);if(file.current)file.current.value='';
      }
      setError(failure);
    } finally {setPending(false);}
  }
  useEffect(()=>{
    // The linked listing is read once when the page opens; the page starts pending for it.
    if(linked) fetchStep(linked).then(value=>show(linked,value),setError).finally(()=>setPending(false));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);
  const expired = step?.state==='issued' && !step.can_submit;
  const proofKey = step ? (expired ? 'proof_expired' : proofCopy.get(step.state)) : undefined;
  const unavailable = error instanceof ApiError && [404,503].includes(error.status);
  const refused = error instanceof ApiError && error.status===403;
  const facts = step ? [
    {label:t.revision,value:formatNumber(step.revision,locale)},
    ...(step.can_submit&&code?[{label:t.proofCode,value:<bdi className="identity-code">{code.code}</bdi>},{label:t.proofDeadline,value:formatDateTime(step.expires_at,locale)}]:[]),
  ] : [];
  return <Card><CardHead id="possession" title={t.listingProof} description={t.listingProofBody}/>
    <div className="account-lookup">
      <Input identifier label={t.listingReference} value={listing} disabled={pending || !!retryKind} onValueChange={value=>{setListing(value.trim());setStep(null);setCode(null);setError(null);if(file.current)file.current.value='';}}/>
      <Button raised variant="outline" disabled={pending || !listing} onClick={()=>void run('read')}>{t.readProof}</Button>
    </div>
    {step && (step.state==='required'?<State title={t.noListingProof} body={t.issueHint} headingLevel={3}/>:<div role="status" className="account-stack">
      <p className="identity-status">{proofKey&&t[proofKey]}</p>{step.reason&&<div className="identity-feedback" data-tone={step.state}><p>{step.reason}</p></div>}
      <Facts aria-label={t.listingProof} items={facts}/>
      {step.can_submit&&!code&&<p className="identity-muted">{t.proofCodeElsewhere}</p>}
    </div>)}
    {step?.can_issue&&<div className="account-actions"><Button raised busy={pending} disabled={!!retryKind && retryKind!=='issue'} onClick={()=>void run('issue')}>{t.issueProof}</Button></div>}
    {step?.can_submit&&code&&<form method="post" className="account-form" onSubmit={event=>{event.preventDefault();void run('submit');}}>
      <label className="account-file identity-file">{t.privatePhoto}<input ref={file} type="file" accept="image/png,.png" required disabled={pending || !!retryKind}/></label>
      <Checkbox label={t.safePhoto} checked={safe} onCheckedChange={setSafe} required disabled={pending || !!retryKind}/>
      <Checkbox label={t.syntheticPhoto} checked={synthetic} onCheckedChange={setSynthetic} required disabled={pending || !!retryKind}/>
      <div className="account-actions"><Button raised type="submit" busy={pending}>{pending?t.working:t.submitProof}</Button></div>
    </form>}
    {retryKind&&<div className="account-actions"><Button raised variant="outline" disabled={pending} onClick={()=>void run(retryKind as 'issue'|'submit')}>{t.retry}</Button></div>}
    {pending&&<p role="status" className="identity-muted">{t.working}</p>}
    {unavailable?<div className="identity-feedback" role="alert"><p>{t.stepUnavailable}</p></div>:refused?<div className="identity-feedback" role="alert"><p>{t.proofNotOwned}</p></div>:<ErrorNotice error={error}/>}
  </Card>;
}
