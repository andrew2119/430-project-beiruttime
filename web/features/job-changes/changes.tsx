'use client';
import { useRef, useState } from 'react';
import { Badge, Button, Card, State, Textarea } from '@beirut-time/ui/foundation';
import { ApiError } from '@/lib/api/client';
import { useLocale } from '@/shell/locale-context';
import { usePageRead } from '@/lib/page-speed/read';
import { authenticatedRequest } from '@/features/identity/session';
import { formatBeirutDateTime } from '../../../packages/ui/src/foundation/numbers';
import en from './en.json';
import ar from './ar.json';
import { changesRoot, orderChangesRead, selected, type Change } from './read';
import './styles.css';

export const words={en,ar};
const LONGEST=500;
/** The service returns this many requests at most. */
export const LISTED=20;
/** Counted the way the service counts: by character, not by storage unit. */
const length=(text:string)=>[...text.trim()].length;

export function problem(error:unknown,t:typeof en){
 if(!(error instanceof ApiError))return t.failed;
 if(error.status===403)return t.errorDenied;
 if(error.status!==409)return t.failed;
 const known:Record<string,string>={change_waiting:t.errorWaiting,change_answered:t.errorAnswered,order_not_open:t.errorClosed};
 return known[error.code]??t.errorMoved;
}
/**
 * One operation key per distinct command, so pressing again after a lost answer cannot record it twice.
 * After every send the requests are read again before the form opens up, so the page shows what was actually saved.
 */
function useSend(scope:string,done:()=>unknown){
 const [busy,setBusy]=useState(false),[failure,setFailure]=useState<unknown>(null),operation=useRef({key:'',command:''});
 async function send(path:string,value:object){
  const body=JSON.stringify(value),command=path+body;
  if(operation.current.command!==command)operation.current={key:crypto.randomUUID(),command};
  setBusy(true);setFailure(null);
  try{
   await authenticatedRequest(changesRoot+path,{method:'POST',accessFingerprint:scope,headers:{'Content-Type':'application/json','Idempotency-Key':operation.current.key},body});
   operation.current={key:'',command:''};await done();return true;
  }catch(error){
   setFailure(error);
   await done();
   return false;
  }finally{setBusy(false);}
 }
 return {busy,failure,send};
}

/** Shown above requests kept on screen after reading them again failed. */
export function Stale({retry}:{retry:()=>void}){
 const locale=useLocale(),t=words[locale];
 return <div className="jc-form">
  <p className="bt-text" role="alert">{t.stale}</p>
  <div className="jc-actions"><Button raised variant="outline" onClick={retry}>{t.retry}</Button></div>
 </div>;
}
export function ChangeFacts({item}:{item:Change}){
 const locale=useLocale(),t=words[locale];
 const when=(value:string)=><time dateTime={value}>{formatBeirutDateTime(value,locale,t.zone)}</time>;
 return <>
  <p><Badge tone={item.state==='accepted'?'success':item.state==='asked'?'warning':'neutral'}>{t[item.state]}</Badge></p>
  <p className="bt-text" dir="auto">{item.request}</p>
  <p className="bt-caption">{t.askedAt}: {when(item.asked_at)}</p>
  {item.reply&&<><p className="bt-caption">{t.reply}</p><p className="bt-text" dir="auto">{item.reply}</p></>}
  {item.answered_at&&<p className="bt-caption">{t.answeredAt}: {when(item.answered_at)}</p>}
 </>;
}
/** `held` stops a send while the requests are being read again or could not be read. */
export function AnswerForm({scope,organization,change,canAccept,held,done}:{scope:string;organization:string;change:string;canAccept:boolean;held:boolean;done:()=>unknown}){
 const locale=useLocale(),t=words[locale],[reply,setReply]=useState(''),[picked,setPicked]=useState(''),{busy,failure,send}=useSend(scope,done);
 const long=length(reply)>LONGEST;
 const answer=(value:'accepted'|'declined')=>{
  if(long||held)return;
  setPicked(value);
  void send(`/order-changes/${encodeURIComponent(change)}/answer${selected(organization)}`,{answer:value,reply:reply.trim()});
 };
 return <div className="jc-form">
  <Textarea label={t.replyLabel} rows={2} value={reply} onValueChange={setReply} disabled={busy} error={long?t.replyLong:undefined}/>
  {!canAccept&&<p className="bt-caption">{t.closed}</p>}
  <div className="jc-actions">
   {canAccept&&<Button raised busy={busy&&picked==='accepted'} disabled={busy||long||held} onClick={()=>answer('accepted')}>{t.accept}</Button>}
   <Button raised variant="outline" busy={busy&&picked==='declined'} disabled={busy||long||held} onClick={()=>answer('declined')}>{t.decline}</Button>
  </div>
  {failure!==null&&<p className="bt-text" role="alert">{problem(failure,t)}</p>}
 </div>;
}
function AskForm({scope,order,held,done}:{scope:string;order:string;held:boolean;done:()=>unknown}){
 const locale=useLocale(),t=words[locale],[text,setText]=useState(''),[tried,setTried]=useState(false),{busy,failure,send}=useSend(scope,done);
 const size=length(text),wrong=size>LONGEST?t.askLong:tried&&!size?t.askShort:undefined;
 async function ask(){
  setTried(true);
  if(held||!size||size>LONGEST)return;
  if(await send(`/orders/${encodeURIComponent(order)}/changes`,{request:text.trim()})){setText('');setTried(false);}
 }
 return <div className="jc-form">
  <Textarea label={t.askLabel} hint={t.askHint} rows={3} value={text} onValueChange={setText} disabled={busy} error={wrong}/>
  <div className="jc-actions"><Button raised busy={busy} disabled={busy||held} onClick={()=>void ask()}>{t.send}</Button></div>
  {failure!==null&&<p className="bt-text" role="alert">{problem(failure,t)}</p>}
 </div>;
}
/** The change requests on one order: the buyer asks here, and the business answers here or on its job changes page. */
export default function OrderChanges({scope,order,organization}:{scope:string;order:string;organization:string}){
 const locale=useLocale(),t=words[locale],read=usePageRead(orderChangesRead(scope,order,organization));
 const done=()=>read.refetch();
 // A failed re-read keeps what is already on screen, and the text being typed, unless access ended.
 const refused=read.error instanceof ApiError&&[401,403,404].includes(read.error.status);
 if(read.error&&(!read.data||refused))return <Card className="jc-card"><State kind="error" headingLevel={2} title={t.unavailable} body={t.unavailableBody}><Button raised variant="outline" onClick={done}>{t.retry}</Button></State></Card>;
 const data=read.data;
 // An order that has no request and cannot take one says nothing about changes.
 if(!data||(!data.items.length&&!data.can_ask))return null;
 return <Card className="jc-card">
  <h2 className="bt-heading">{t.panel}</h2>
  <p className="bt-caption">{t.terms}</p>
  {read.error&&<Stale retry={done}/>}
  {data.items.length>0&&<ul className="jc-list">{data.items.map(item=><li key={item.change_id} className="jc-item">
   <ChangeFacts item={item}/>
   {data.can_answer&&item.state==='asked'&&<AnswerForm scope={scope} organization={organization} change={item.change_id} canAccept={data.can_accept} held={Boolean(read.error)||read.isFetching} done={done}/>}
  </li>)}</ul>}
  {data.items.length>=LISTED&&<p className="bt-caption">{t.newest}</p>}
  {data.role==='buyer'&&(data.can_ask?<AskForm scope={scope} order={order} held={Boolean(read.error)||read.isFetching} done={done}/>
   :data.items.some(item=>item.state==='asked')&&<p className="bt-caption">{t.waiting}</p>)}
 </Card>;
}
