'use client';
import { useState } from 'react';
import { Button, Card, CardActions, CardHead, Facts, Input, StatusBadge, Textarea, formatUsd } from '@beirut-time/ui/foundation';
import { formatBeirutDateTime } from '../../../packages/ui/src/foundation/numbers';
import { useLocale } from '@/shell/locale-context';
import { businessCopy } from './business-copy';
import { LIMITS, emptyDraft, priceOf, quoteCommand, stageOf, type BusinessRequest, type BusinessSend, type Draft } from './business-quote';

const TONE = {needsQuote:'warning',needsApproval:'warning',quoted:'neutral',accepted:'success'} as const;
const said = (text:string)=><bdi>{text}</bdi>;

export function RequestCard({item,viewer,locked,onSend}:{item:BusinessRequest;viewer:string;locked:boolean;onSend:(send:BusinessSend)=>void}) {
  const locale = useLocale(), t = businessCopy[locale];
  const stage = stageOf(item), quote = item.quote;
  const [rewriting,setRewriting] = useState(false);
  const writing = stage !== 'accepted' && (!quote || rewriting);
  return <Card as="article" className="cleaning-card">
    <CardHead headingLevel={2} title={t.request} status={<StatusBadge tone={TONE[stage]}>{t[stage]}</StatusBadge>}/>
    <Facts items={[
      {key:'areas',label:t.areas,value:item.areas.map(area=>t[area]).join(' · ')},
      {key:'condition',label:t.condition,value:said(item.condition)},
      {key:'limits',label:t.limits,value:said(item.preservation_limits)},
      {key:'received',label:t.received,value:<time dateTime={item.submitted_at}>{formatBeirutDateTime(item.submitted_at,locale,t.zone)}</time>},
    ]}/>
    <p className="notice">{t.noPolish}</p>
    {writing ? <QuoteForm item={item} locked={locked} onSend={onSend} onKeep={quote ? ()=>setRewriting(false) : null}/>
    : quote && <>
      <Facts items={[
        {key:'process',label:t.process,value:said(quote.process)},
        {key:'limitations',label:t.limitations,value:said(quote.limitations)},
        {key:'lead',label:t.leadTime,value:said(quote.lead_time)},
        {key:'terms',label:t.terms,value:said(quote.terms)},
        {key:'price',label:t.price,value:<bdi>{formatUsd(quote.price_minor,locale)}</bdi>},
      ]}/>
      <p className="bt-description">{t.fee}</p>
      {stage === 'accepted' ? <p>{t.acceptedNote}</p> : <>
        {stage === 'quoted' ? <p>{t.sentNote}</p> : quote.assessor_id === viewer && <p>{t.waitSecond}</p>}
        <CardActions main={stage === 'needsApproval' && quote.assessor_id !== viewer
          ? <Button raised disabled={locked} onClick={()=>onSend({kind:'approval',request_id:item.request_id,body:{quote_id:quote.quote_id}})}>{t.approve}</Button> : undefined}>
          <Button raised variant="outline" disabled={locked} onClick={()=>setRewriting(true)}>{t.rewrite}</Button>
        </CardActions>
      </>}
    </>}
  </Card>;
}

function QuoteForm({item,locked,onSend,onKeep}:{item:BusinessRequest;locked:boolean;onSend:(send:BusinessSend)=>void;onKeep:(()=>void)|null}) {
  const locale = useLocale(), t = businessCopy[locale];
  const [draft,setDraft] = useState<Draft>(emptyDraft);
  const field = (key:keyof Draft)=>(value:string)=>setDraft(current=>({...current,[key]:value}));
  const ready = quoteCommand(item,draft,()=>'') !== null;
  const long = (key:keyof typeof LIMITS)=>draft[key].length > LIMITS[key] ? t.tooLong : undefined;
  return <form className="cleaning-form" onSubmit={event=>{event.preventDefault();const send = quoteCommand(item,draft,()=>crypto.randomUUID());if (send && !locked) onSend(send);}}>
    <Textarea label={t.process} value={draft.process} onValueChange={field('process')} disabled={locked} required error={long('process')}/>
    <Textarea label={t.limitations} value={draft.limitations} onValueChange={field('limitations')} disabled={locked} required error={long('limitations')}/>
    <Input label={t.leadTime} value={draft.lead_time} onValueChange={field('lead_time')} disabled={locked} required error={long('lead_time')}/>
    <Textarea label={t.terms} value={draft.terms} onValueChange={field('terms')} disabled={locked} required error={long('terms')}/>
    <Input label={t.priceInput} inputMode="decimal" dir="ltr" value={draft.price} onValueChange={field('price')} disabled={locked} required
      hint={t.priceHint} error={draft.price.trim() && priceOf(draft.price) === null ? t.priceInvalid : undefined}/>
    <p className="bt-description">{t.fee}</p>
    {onKeep && <p className="bt-description">{t.replaces}</p>}
    <CardActions main={<Button type="submit" raised disabled={locked || !ready}>{t.sendQuote}</Button>}>
      {onKeep && <Button raised variant="outline" disabled={locked} onClick={onKeep}>{t.keep}</Button>}
    </CardActions>
  </form>;
}
