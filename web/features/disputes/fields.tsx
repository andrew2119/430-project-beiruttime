'use client';
import type { FormEvent, Ref } from 'react';
import { BadgeDollarSign, HandCoins, MessageSquareReply, Scale } from 'lucide-react';
import { Button, Input, Label, Segmented, Textarea } from '@beirut-time/ui/foundation';
import type { Command } from '@contracts/contracts-trust/disputes/v1';
import type { Locale } from '@/lib/i18n';
import { MEDIA_TYPES } from './api';
import type { Draft } from './model';
import { copy } from './copy';

const icons = {open:<Scale/>,respond:<MessageSquareReply/>,refund:<HandCoins/>,release:<BadgeDollarSign/>} as const;

export function DisputeFields({locale,draft,onDraft,kind,onKind,actions,locked,ready,fileInput,onSubmit}:{
  locale:Locale; draft:Draft; onDraft:(draft:Draft)=>void; kind:Command['kind']; onKind:(kind:Command['kind'])=>void;
  actions:Command['kind'][]; locked:boolean; ready:boolean; fileInput:Ref<HTMLInputElement>; onSubmit:()=>void;
}) {
  const t = copy[locale];
  return <form className="disputes-form" onSubmit={(event:FormEvent)=>{event.preventDefault();onSubmit();}}>
    {actions.length > 1 && <div className="disputes-choice">
      <p>{t.action}</p>
      <Segmented label={t.action} locale={locale} value={kind} disabled={locked} options={actions.map(id=>({value:id,label:t.actions[id],icon:icons[id]}))} onValueChange={value=>onKind(value as Command['kind'])}/>
    </div>}
    <Textarea label={t.reason} id="dispute-reason" required value={draft.reason} disabled={locked} onValueChange={value=>onDraft({...draft,reason:value.slice(0,4000)})}/>
    {kind === 'refund' && <Input label={t.amount} id="dispute-amount" inputMode="decimal" required value={draft.amount} disabled={locked} onValueChange={value=>onDraft({...draft,amount:value})}/>}
    <div className="disputes-file">
      <Label htmlFor="dispute-file">{t.file}</Label>
      <input ref={fileInput} id="dispute-file" className="bt-sr-only" type="file" tabIndex={-1} accept={MEDIA_TYPES.join(',')} disabled={locked} onChange={event=>onDraft({...draft,file:event.target.files?.[0] ?? null})}/>
      <div className="disputes-pick">
        <Button raised variant="outline" size="sm" disabled={locked} onClick={()=>document.getElementById('dispute-file')?.click()}>{t.chooseFile}</Button>
        <span dir="auto">{draft.file ? draft.file.name : t.noFile}</span>
      </div>
    </div>
    <div className="disputes-actions"><Button raised type="submit" disabled={locked || !ready}>{t.send[kind]}</Button></div>
  </form>;
}
