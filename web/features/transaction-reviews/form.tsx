'use client';
import { useState } from 'react';
import { Button, ButtonLink, Select, State, Textarea, formatNumber } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { localizePath } from '@/shell/paths';
import type { Outcome, ReleasedPurchase, ReviewCommand } from './api';
import { copy } from './copy';

export type Transport = (command:ReviewCommand) => Promise<Outcome>;
/** The seller a public page is addressed by: the business for a shop, the person for a private seller. */
export const sellerOf=(purchase:ReleasedPurchase)=>purchase.organization_id??purchase.seller_id;

export function ReviewLink({purchase}:{purchase:ReleasedPurchase}) {
  const locale=useLocale()==='ar'?'ar':'en';
  return <ButtonLink raised href={localizePath(`/reviews?seller=${encodeURIComponent(sellerOf(purchase))}`,locale)}>{copy[locale].read}</ButtonLink>;
}

/** The first send fixes the command; every later send repeats it unchanged until the service gives a final answer. */
export function ReviewForm({purchase,actor,transport,onSend,onSaved,onReload}:{purchase:ReleasedPurchase;actor:string;transport:Transport;onSend:()=>void;onSaved?:()=>void;onReload:()=>void|Promise<boolean>}) {
  const locale=useLocale(), t=copy[locale==='ar'?'ar':'en'];
  const [rating,setRating]=useState('5');
  const [text,setText]=useState('');
  const [command,setCommand]=useState<ReviewCommand|null>(null);
  const [outcome,setOutcome]=useState<Outcome|null>(null);
  const [busy,setBusy]=useState(false);
  const messages={placeholder:t.placeholder,filter:t.filter,emptyTitle:t.noOptions,emptyBody:t.noOptionsBody,close:t.close,loading:t.optionsLoading,errorTitle:t.unavailable,errorBody:t.unavailableBody,retry:t.retry};
  async function submit() {
    if(busy||!text.trim())return;
    const sent:ReviewCommand=command??{operation_id:crypto.randomUUID(),subject_id:purchase.purchase_id,watch_id:purchase.watch_id,actor_id:actor,organization_id:purchase.organization_id,
      expected_revision:0,source_revision:purchase.source_revision,quote_revision:purchase.quote_revision,policy_revision:purchase.policy_revision,kind:'create',rating:Number(rating),text};
    setCommand(sent);setOutcome(null);setBusy(true);onSend();
    try {const answer=await transport(sent);setOutcome(answer);if(answer==='saved')onSaved?.();}
    catch {setOutcome('pending');}
    finally {setBusy(false);}
  }
  async function reload() {
    if(busy)return;
    setBusy(true);
    const fresh=await onReload();
    setBusy(false);
    if(fresh!==false){setCommand(null);setOutcome(null);}
  }
  if(outcome==='saved')return <State live headingLevel={3} title={t.saved} body={t.savedBody}>
    <ReviewLink purchase={purchase}/>
  </State>;
  const closed=outcome==='denied'||outcome==='stale';
  return <form className="transaction-reviews-form" onSubmit={event=>{event.preventDefault();void submit();}}>
    <Select messages={messages} id={`review-rating-${purchase.purchase_id}`} label={t.rating} value={rating} disabled={command!==null} onValueChange={setRating} options={[5,4,3,2,1].map(value=>({value:String(value),label:`${formatNumber(value,locale)} ${t.of}`}))}/>
    <Textarea id={`review-text-${purchase.purchase_id}`} label={t.text} hint={t.textHint} required rows={4} disabled={command!==null} value={text} onValueChange={value=>setText(Array.from(value).slice(0,2000).join(''))}/>
    {outcome&&<State live kind="error" headingLevel={3} title={t[outcome]} body={t[`${outcome}Body`]}/>}
    {closed?<Button raised type="button" busy={busy} disabled={busy} onClick={()=>void reload()}>{t.reload}</Button>
      :<Button raised type="submit" busy={busy} disabled={busy||!text.trim()}>{busy?t.sending:command?t.again:t.send}</Button>}
  </form>;
}
