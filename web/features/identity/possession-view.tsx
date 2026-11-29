'use client';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Button, Card, Checkbox, Input, State } from '@beirut-time/ui/foundation';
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
/** The proof step is not running for this listing yet, so nothing of an earlier step is shown. */
const stepMissing = (failure:unknown) => failure instanceof ApiError && [404,503].includes(failure.status);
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

const PNG_SIGNATURE = [137,80,78,71,13,10,26,10];
const isPng = (bytes:Uint8Array) => PNG_SIGNATURE.every((byte,index)=>bytes[index]===byte);
const critical = (kind:string) => kind.charCodeAt(0)>=65 && kind.charCodeAt(0)<=90;
/**
 * The listing review takes a PNG as it is only when it is 8-bit grey, colour or with alpha, not interlaced
 * or animated, at most four million pixels, and holds no other required chunk (a palette, for one).
 * Any other photo, a JPEG included, is redrawn into that form before it is sent.
 */
function sendableAsIs(bytes:Uint8Array) {
  if(!isPng(bytes)) return false;
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  let offset = 8, header = false;
  while(offset+12<=bytes.length) {
    const length = view.getUint32(offset), kind = String.fromCharCode(...bytes.subarray(offset+4,offset+8));
    if(offset+12+length>bytes.length) return false;
    if(!header) {
      if(kind!=='IHDR' || length!==13) return false;
      const width = view.getUint32(offset+8), height = view.getUint32(offset+12), depth = view.getUint8(offset+16), color = view.getUint8(offset+17);
      const plain = view.getUint8(offset+18)===0 && view.getUint8(offset+19)===0 && view.getUint8(offset+20)===0;
      if(!width || !height || width*height>4_000_000 || depth!==8 || ![0,2,4,6].includes(color) || !plain) return false;
      header = true;
    } else if(kind==='IEND') return length===0 && offset+12===bytes.length;
    else if(kind==='acTL' || (kind!=='IDAT' && critical(kind))) return false;
    offset += 12+length;
  }
  return false;
}
function base64(bytes:Uint8Array) {
  let binary = '';
  for(let start=0; start<bytes.length; start+=0x8000) binary += String.fromCharCode(...bytes.subarray(start,start+0x8000));
  return btoa(binary);
}
// The review takes a PNG. A PNG within the limit is sent as chosen; a JPEG, or a PNG above the limit, is redrawn
// here as a PNG, upright and without its camera details, at the largest of these sizes that fits within the limit.
const PHOTO_SIDES = [1600,1200,900,700,560,480];
async function redrawnAsPng(photo:Blob) {
  if(typeof createImageBitmap!=='function' || typeof document==='undefined') throw new ApiError(422,'invalid_photo','');
  const bitmap = await createImageBitmap(photo,{imageOrientation:'from-image'}).catch(()=>{ throw new ApiError(422,'invalid_photo',''); });
  try {
    for(const side of PHOTO_SIDES) {
      const scale = Math.min(1, side/Math.max(bitmap.width,bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1,Math.round(bitmap.width*scale)); canvas.height = Math.max(1,Math.round(bitmap.height*scale));
      canvas.getContext('2d')?.drawImage(bitmap,0,0,canvas.width,canvas.height);
      const drawn = await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/png'));
      if(drawn && drawn.size<=POSSESSION_PHOTO_MAX) return new Uint8Array(await drawn.arrayBuffer());
    }
  } finally { bitmap.close(); }
  throw new ApiError(422,'invalid_photo','');
}
export async function photoBase64(photo:Blob) {
  if(photo.size<=POSSESSION_PHOTO_MAX) {
    const bytes = new Uint8Array(await photo.arrayBuffer());
    if(sendableAsIs(bytes)) return base64(bytes);
  }
  return base64(await redrawnAsPng(photo));
}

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
  const {t} = useIdentityCopy();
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
        if(!photo || !safe || !synthetic || !code || !step) throw new ApiError(422,'invalid_photo','');
        body = JSON.stringify({revision:step.revision,challenge_id:code.challenge_id,code:code.code,photo_base64:await photoBase64(photo)});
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
      if(kind==='submit') {
        storeCode(done,null);setCode(null);if(file.current) file.current.value='';
        // The proof is in; when the step cannot be read back just now, the answer to the submission stands.
        const sent = step;
        try { await read(done); } catch { if(sent) setStep({...sent,revision:result.revision,state:result.state,can_issue:false,can_submit:false}); }
        return;
      }
      await read(done);
    } catch(failure) {
      // Whatever was asked, a step that is not running leaves nothing of an earlier step on screen; a send whose
      // result is unknown keeps only its Retry, which repeats the same request and so cannot send twice.
      if(stepMissing(failure)) {setStep(null);setCode(null);}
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
    if(linked) fetchStep(linked).then(value=>show(linked,value),failure=>{if(stepMissing(failure)){setStep(null);setCode(null);}setError(failure);}).finally(()=>setPending(false));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);
  const expired = step?.state==='issued' && !step.can_submit;
  const proofKey = step ? (expired ? 'proof_expired' : proofCopy.get(step.state)) : undefined;
  const unavailable = stepMissing(error);
  const refused = error instanceof ApiError && error.status===403;
  return <Card><h2 id="possession">{t.listingProof}</h2><p>{t.listingProofBody}</p>
    <Input label={t.listingReference} value={listing} disabled={pending || !!retryKind} onValueChange={value=>{setListing(value.trim());setStep(null);setCode(null);setError(null);if(file.current)file.current.value='';}}/>
    <Button disabled={pending || !listing} onClick={()=>void run('read')}>{t.readProof}</Button>
    {step && (step.state==='required'?<State title={t.noListingProof} body={t.issueHint}/>:<div role="status">
      <p>{proofKey&&t[proofKey]}</p>{step.reason&&<p>{step.reason}</p>}
      {step.can_submit&&(code?<><p>{t.proofCode}: <bdi>{code.code}</bdi></p><p>{t.proofDeadline}: <bdi>{step.expires_at}</bdi></p></>:<p>{t.proofCodeElsewhere}</p>)}
    </div>)}
    {step?.can_issue&&<Button disabled={pending || !!retryKind && retryKind!=='issue'} onClick={()=>void run('issue')}>{t.issueProof}</Button>}
    {step?.can_submit&&code&&<form method="post" className="account-form" onSubmit={event=>{event.preventDefault();void run('submit');}}>
      <label className="account-file">{t.privatePhoto}<input ref={file} type="file" accept="image/jpeg,image/png,.jpg,.jpeg,.png" required disabled={pending || !!retryKind}/></label>
      <Checkbox label={t.safePhoto} checked={safe} onCheckedChange={setSafe} required disabled={pending || !!retryKind}/>
      <Checkbox label={t.syntheticPhoto} checked={synthetic} onCheckedChange={setSynthetic} required disabled={pending || !!retryKind}/>
      <Button type="submit" disabled={pending}>{pending?t.working:t.submitProof}</Button>
    </form>}
    {retryKind&&<Button disabled={pending} onClick={()=>void run(retryKind as 'issue'|'submit')}>{t.retry}</Button>}
    {pending&&<p role="status">{t.working}</p>}
    {unavailable?<div className="identity-feedback" role="alert"><p>{t.stepUnavailable}</p></div>:refused?<div className="identity-feedback" role="alert"><p>{t.proofNotOwned}</p></div>:<ErrorNotice error={error}/>}
  </Card>;
}
