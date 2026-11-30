'use client';
import { useRef, useState, type FormEvent } from 'react';
import { Button, Card, Textarea } from '@beirut-time/ui/foundation';
import { ApiError } from '@/lib/api/client';
import { useLocale } from '@/shell/locale-context';
import type { ReturnRecord } from '@contracts/contracts-orders/journal/after-order';
import { afterCopy } from './after-copy';
import { recordHandover } from './read';

/** Server refusals that mean the page is behind the record. */
const BEHIND=['stale_revision','binding_changed','return_recorded','return_not_waiting','return_unavailable'];

/** The buyer's request, or the assigned person's decision. Both need a written reason. */
export function ReturnForm({scope,organization,current,kind,refresh}:{scope:string;organization:string;current:ReturnRecord;kind:'request'|'decide';refresh:()=>void}) {
  const locale=useLocale(),a=afterCopy[locale];
  const [reason,setReason]=useState(''),[saving,setSaving]=useState(false),[message,setMessage]=useState('');
  const sent=useRef({body:'',key:''});
  async function save(outcome?:'permit'|'decline') {
    if(saving)return;
    const text=reason.trim();
    if(!text||text.length>1000){setMessage(a.reasonInvalid);return;}
    const body=JSON.stringify({expected_revision:current.order_revision,reason:text,...(outcome?{outcome}:{})});
    // The same record keeps its key, so a retry after a lost answer is saved once.
    if(sent.current.body!==body)sent.current={body,key:crypto.randomUUID()};
    setSaving(true);setMessage('');
    try {
      await recordHandover(scope,current.order_id,organization,kind==='request'?'request':'decision',body,sent.current.key);
      refresh();
    } catch(error) {
      const code=error instanceof ApiError?error.code:'';
      if(BEHIND.includes(code)){setMessage(a.stale);refresh();}
      else if(code==='payment_not_held'){setMessage(a.payment_not_held);refresh();}
      else setMessage(code==='operator_required'?a.operator:a.failed);
    } finally {setSaving(false);}
  }
  const submit=(event:FormEvent)=>{event.preventDefault();if(kind==='request')void save();};
  return <Card className="orders-panel"><h2 className="bt-heading">{kind==='request'?a.requestTitle:a.decideTitle}</h2>
    {kind==='request'&&<p className="bt-text">{a.requestNote}</p>}
    <form className="orders-form" onSubmit={submit} noValidate>
      <Textarea label={kind==='request'?a.why:a.decisionReason} value={reason} onValueChange={setReason} rows={3}/>
      {message&&<p className="bt-text" role="alert">{message}</p>}
      {kind==='request'?<Button raised type="submit" disabled={saving}>{saving?a.saving:a.sendRequest}</Button>
        :<div className="orders-links">
          <Button raised type="button" disabled={saving||current.hold!==null} onClick={()=>void save('permit')}>{a.permit}</Button>
          <Button raised type="button" variant="outline" disabled={saving} onClick={()=>void save('decline')}>{a.decline}</Button>
        </div>}
    </form>
  </Card>;
}
