'use client';
import { useRef, useState, type FormEvent } from 'react';
import { Button, Card, Input, Select, Textarea } from '@beirut-time/ui/foundation';
import { normalizeDigits } from '@beirut-time/i18n';
import { ApiError } from '@/lib/api/client';
import { useLocale } from '@/shell/locale-context';
import type { Handover, HandoverProblem } from '@contracts/contracts-orders/journal/after-order';
import { afterCopy } from './after-copy';
import { beirutClock, beirutInstants } from '@/gateway/beirut-time';
import { copy } from './copy';
import { recordHandover } from './read';

type Matches='yes'|HandoverProblem;
const lines=(value:string)=>value.split('\n').map(line=>line.trim()).filter(Boolean);
const within=(value:string,most:number)=>value.length>0&&value.length<=most;
/** Server refusals that mean the page is behind the record. */
const BEHIND=['stale_revision','binding_changed','handover_recorded','handover_required','return_not_expected'];

type Current=Pick<Handover,'order_id'|'order_revision'|'hold'|'assignment_id'>;
type Kind='handover'|'receipt'|'return'|'expert_receipt'|'expert_handover';
const TITLE={handover:'handoverTitle',receipt:'receiptTitle',return:'returnTitle',expert_receipt:'expertReceiptTitle',expert_handover:'expertHandoverTitle'} as const;
/** listed is what left with the watch, offered back when it returns. */
export function HandoverForm({scope,organization,current,kind,listed=[],refresh}:{scope:string;organization:string;current:Current;kind:Kind;listed?:string[];refresh:()=>void}) {
  const locale=useLocale(),t=copy[locale],a=afterCopy[locale];
  // The prefilled time keeps the instant it was read at, so it stays exact in a repeated hour.
  const [opened]=useState(()=>{const instant=Date.now();return {...beirutClock(instant),instant:new Date(instant).toISOString()};});
  const [watch,setWatch]=useState(''),[accessories,setAccessories]=useState(listed.join('\n')),[condition,setCondition]=useState(''),[place,setPlace]=useState('');
  const [date,setDate]=useState(opened.date),[time,setTime]=useState(opened.time),[matches,setMatches]=useState<Matches|null>(kind==='return'?null:'yes');
  const [which,setWhich]=useState<string|null>(null),[edited,setEdited]=useState(false);
  const [saving,setSaving]=useState(false),[message,setMessage]=useState('');
  const sent=useRef({body:'',key:''});
  // A handover states what left; the other records also say whether it matches.
  const handing=kind==='handover'||kind==='expert_handover',expert=kind==='expert_receipt'||kind==='expert_handover';
  const blocked=current.hold!==null&&matches==='yes';
  const typedDate=normalizeDigits(date).trim(),typedTime=normalizeDigits(time).trim().padStart(5,'0');
  const instants=beirutInstants(typedDate,typedTime);
  // Typing the prefilled digits again is still a typed time.
  const repeated=edited&&instants.length===2;
  async function save(event:FormEvent) {
    event.preventDefault();
    if(saving||blocked)return;
    // A returned watch is never taken as matching until someone says so.
    if(matches===null){setMessage(a.chooseMatches);return;}
    const occurred=!edited?opened.instant:!repeated?instants[0]:which===null?undefined:instants[Number(which)];
    if(repeated&&!occurred){setMessage(a.chooseWhich);return;}
    const items=lines(accessories);
    if(!occurred||!within(watch.trim(),300)||!within(condition.trim(),2000)||!within(place.trim(),200)||items.length>20||items.some(item=>item.length>200)) {
      setMessage(a.invalid);return;
    }
    const body=JSON.stringify({expected_revision:current.order_revision,actual_watch:watch.trim(),accessories:items,condition:condition.trim(),location:place.trim(),occurred_at:occurred,
      ...(handing?{}:{matches}),...(expert?{assignment_id:current.assignment_id}:{})});
    // The same record keeps its key, so a retry after a lost answer is saved once.
    if(sent.current.body!==body)sent.current={body,key:crypto.randomUUID()};
    setSaving(true);setMessage('');
    try {
      await recordHandover(scope,current.order_id,organization,kind,body,sent.current.key);
      refresh();
    } catch(error) {
      const code=error instanceof ApiError?error.code:'';
      if(BEHIND.includes(code)){setMessage(a.stale);refresh();}
      else if(code==='cancellation_hold'||code==='payment_not_held'){setMessage(a[code]);refresh();}
      else setMessage(code.startsWith('assurance_')?a.assurance:code==='invalid_handover'?a.future:code==='invalid_receipt'?a.receiptTime:code==='operator_required'?a.operator:code==='inspection_required'?a.inspection:a.failed);
    } finally {setSaving(false);}
  }
  const messages={placeholder:t.select,filter:t.filter,emptyTitle:t.noOptions,emptyBody:t.noOptionsBody,close:t.close,loading:t.loading,errorTitle:t.unavailable,errorBody:t.unavailableBody,retry:t.retry};
  const options=(['yes','wrong_watch','missing_accessories','condition'] as const).map(value=>({value,label:a[`match_${value}`]}));
  return <Card className="orders-panel"><h2 className="bt-heading">{a[TITLE[kind]]}</h2>
    <form className="orders-form" onSubmit={event=>void save(event)} noValidate>
      {!handing&&<Select label={kind==='return'?a.matchesReturn:kind==='expert_receipt'?a.expertMatches:a.matches} value={matches} onValueChange={value=>setMatches(value as Matches)} options={options} messages={messages}/>}
      <Input label={a.actualWatch} value={watch} onValueChange={setWatch} required/>
      <Textarea label={a.accessories} value={accessories} onValueChange={setAccessories} rows={3}/>
      {kind==='return'&&<p className="bt-caption">{a.sentList}</p>}
      <Textarea label={a.condition} value={condition} onValueChange={setCondition} rows={3}/>
      <Input label={a.place} value={place} onValueChange={setPlace} required/>
      <Input label={a.date} type="date" value={date} onValueChange={value=>{setDate(value);setWhich(null);setEdited(true);}} dir="ltr" required/>
      <Input label={a.time} type="time" value={time} onValueChange={value=>{setTime(value);setWhich(null);setEdited(true);}} dir="ltr" required/>
      {repeated&&<Select label={a.which} value={which} onValueChange={setWhich} options={[{value:'0',label:a.before},{value:'1',label:a.after}]} messages={messages}/>}
      {message&&<p className="bt-text" role="alert">{message}</p>}
      <Button raised type="submit" disabled={saving||blocked}>{saving?a.saving:kind==='handover'?a.saveHandover:kind==='expert_handover'?a.saveExpertHandover:kind==='receipt'||kind==='expert_receipt'?(matches==='yes'?a.saveReceipt:a.saveProblem):matches===null||matches==='yes'?a.saveReturn:a.saveIncomplete}</Button>
    </form>
  </Card>;
}
