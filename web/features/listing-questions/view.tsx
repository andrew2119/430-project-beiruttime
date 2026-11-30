'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, ButtonLink, Card, CardHead, CardActions, Input, Textarea, State, RowSkeleton, formatNumber, Dialog, DialogContent } from '@beirut-time/ui/foundation';
import { PageHeader, PageFrame, PageBody } from '@/shell/foundation/page';
import { ApiError } from '@/lib/api/client';
import { useLocale } from '@/shell/locale-context';
import { authenticatedRequest, useSession, useSessionState, refreshSession, signInHref } from '@/features/identity/session';
import { ChosenWatch, SignInWall } from '@/features/pricing/shared';
import { definePageRead } from '@/lib/page-speed/definition';
import { usePageRead } from '@/lib/page-speed/read';
import type { Command, ListingQuestions, Question, PrivateReview, Receipt } from '@contracts/contracts-comms/listing-questions';
import { copy } from './copy';
const base='/api/web/v1/communications/v1/listing-questions/';
// Questions open to signed-in people only; communications checks the published listing and the asker on every request.
export const questionsRead=definePageRead({key:(listing:string,page:number)=>['listing-questions.v1',listing,page],ask:(signal,listing:string,page:number)=>authenticatedRequest<ListingQuestions>(`${base}${encodeURIComponent(listing)}?page=${page}`,{signal}),warm:'open-only',fresh:0});
type Status='pending'|'held'|'done'|'denied'|'stale'|'unavailable'|'refused';
const valid=(text:string)=>text.trim().length>0 && text.length<=2000;
export function Questions({listing,onPending,signedIn}:{listing:string;onPending:(value:boolean)=>void;signedIn:boolean}) {
 const locale=useLocale(),c=copy[locale==='ar'?'ar':'en'];
 const [page,setPage]=useState(0),[text,setText]=useState(''),[reason,setReason]=useState(''),[answer,setAnswer]=useState('');
 const [matches,setMatches]=useState<Question[]|null>(null),[checked,setChecked]=useState('');
 const [status,setStatus]=useState<Status|null>(null),[busy,setBusy]=useState(false),[pending,setPending]=useState<Command|null>(null);
 const [selected,setSelected]=useState<Question|null>(null),[receipt,setReceipt]=useState<Receipt|null>(null);
 const [reference,setReference]=useState(''),[review,setReview]=useState<PrivateReview|null>(null);
 const [retryRead,setRetryRead]=useState<'suggest'|'review'|null>(null);
 const [matchPage,setMatchPage]=useState(0),[matchTotal,setMatchTotal]=useState(0);
 const [reviewPages,setReviewPages]=useState({reports:0,appeals:0});
 const gate=useRef(false),data=usePageRead(useMemo(()=>listing&&signedIn?questionsRead(listing,page):null,[listing,page,signedIn]));
 useEffect(()=>{onPending(busy||pending!==null);return ()=>onPending(false);},[busy,onPending,pending]);
 const url=base+encodeURIComponent(listing);
 async function suggest(targetPage=0){
  if(gate.current)return;gate.current=true;setBusy(true);
  try {const result=await authenticatedRequest<{items:Question[];total:number;page:number}>(`${url}/suggest`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text,page:targetPage})});setMatches(result.items);setMatchTotal(result.total);setMatchPage(result.page);setChecked(text);setStatus(null);setRetryRead(null);}
  catch(error){const denied=error instanceof ApiError && [401,403].includes(error.status);setStatus(denied?'denied':'unavailable');setMatchPage(targetPage);setRetryRead(denied?null:'suggest');}finally{gate.current=false;setBusy(false);}
 }
 async function openReview(reportsPage=0,appealsPage=0){
  if(gate.current)return;gate.current=true;setBusy(true);setReview(null);setSelected(null);setReviewPages({reports:reportsPage,appeals:appealsPage});
  try{const result=await authenticatedRequest<PrivateReview>(`${url}/review/${encodeURIComponent(reference)}?reports_page=${reportsPage}&appeals_page=${appealsPage}`);setReview(result);setSelected(result);setStatus(null);setRetryRead(null);}
  catch(error){const denied=error instanceof ApiError && [401,403].includes(error.status);setStatus(denied?'denied':'unavailable');setRetryRead(denied?null:'review');}finally{gate.current=false;setBusy(false);}
 }
 async function send(kind:Command['kind'],row?:Question){
  if(!data.data||gate.current)return;gate.current=true;setBusy(true);setStatus('pending');
  const body=pending??{operation_id:crypto.randomUUID(),kind,watch_id:data.data.watch_id,source_revision:data.data.source_revision,expected_revision:row?.revision??0,question_id:row?.id??crypto.randomUUID(),text:kind==='ask'?text:kind==='answer'?answer:reason};
  setPending(body);
  try{
   const retained=pending?await authenticatedRequest<Receipt|{state:'pending';operation_id:string}>(`${url}/operations/${encodeURIComponent(body.operation_id)}`):null;
   const result=retained&&retained.state!=='pending'?retained:await authenticatedRequest<Receipt>(`${url}/commands`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
   setPending(null);setReceipt(result);setStatus(result.state==='held'?'held':'done');setSelected(null);setReview(null);
   if(kind==='ask'){setText('');setMatches(null);setChecked('');}
   void data.refetch();
  }catch(error){
   // A refused answer keeps its dialog and draft open so the seller can rewrite it.
   const refused=error instanceof ApiError&&error.status===422&&error.code==='answer_refused';
   if(!refused)setSelected(null);
   if(error instanceof ApiError && [400,401,403,404,409,422].includes(error.status)){if(!pending)setPending(null);setStatus(error.status===409?'stale':refused?'refused':'denied');void data.refetch();}
   else setStatus('pending');
  }finally{gate.current=false;setBusy(false);}
 }
 const privateAllowed=data.data?.can_moderate===true&&!data.isError&&(!review||data.data.assigned_question_ids.includes(review.id));
 if(review&&!privateAllowed){setReview(null);setSelected(null);setReason('');}
 const locked=busy||pending!==null;
 const accessDenied=data.error instanceof ApiError && [401,403].includes(data.error.status);
 const refused=data.error instanceof ApiError && data.error.status===403 && data.error.code==='forbidden';
 const closed=data.error instanceof ApiError && ([404,422].includes(data.error.status)||(data.error.status===403&&!refused));
 const seller=data.data?.can_answer===true,moderator=data.data?.can_moderate===true;
 // The question has to be checked against earlier answers before it can be sent.
 const ready=checked===text&&valid(text);
 const outcome=status&&status!=='refused'?{pending:[c.pending,c.recovery],held:[c.heldTitle,c.held],done:[c.done,''],denied:[c.deniedTitle,c.denied],stale:[c.staleTitle,c.stale],unavailable:[c.unavailable,c.readRecovery]}[status]:null;
 return <>
  {data.isPending&&listing&&<><State kind="loading" title={c.loading}/><RowSkeleton/></>}
  {data.isError&&closed&&<State title={c.closed} body={c.closedBody}><ButtonLink raised variant="outline" size="sm" href={`/${locale}/watches`}>{c.browse}</ButtonLink></State>}
  {data.isError&&refused&&<State title={c.notOpen} body={c.notOpenBody}/>}
  {data.isError&&data.error instanceof ApiError&&data.error.status===401&&<State title={c.signedOut} body={c.sign}><ButtonLink raised href={signInHref(`/questions?listing=${encodeURIComponent(listing)}`,locale)}>{c.signin}</ButtonLink></State>}
  {data.isError&&!accessDenied&&!closed&&<State kind="error" title={c.unavailable} body={c.loadFailed}><Button raised variant="outline" size="sm" disabled={busy} onClick={()=>void data.refetch()}>{c.retry}</Button></State>}
  {data.data&&!accessDenied&&<>
   {data.data.total===0?<div data-page-answer><State title={c.empty} body={seller?c.emptySeller:c.emptyBody}/></div>:<Card as="section">
    <CardHead title={c.listTitle}/>
    <p className="bt-description" data-page-answer>{c.count}: {formatNumber(data.data.total,locale)}</p>
    {data.data.items.length>0&&<ul className="grid gap-4">{data.data.items.map(row=><li key={row.id} className="grid gap-2" data-question={row.id}>
     <p className="bt-text font-semibold" dir="auto">{row.question}</p>
     {row.answer?<><p className="bt-description">{c.answered}</p><p className="bt-text" dir="auto">{row.answer}</p></>:<p className="bt-description">{c.waiting}</p>}
     {moderator&&<p className="bt-description">{c.reference}: <bdi>{row.id}</bdi></p>}
     <CardActions><Button raised variant="outline" size="sm" disabled={locked||!signedIn} onClick={()=>{setSelected(row);setReview(null);setReason('');setAnswer('');}}>{seller?c.actions:c.report}</Button></CardActions>
    </li>)}</ul>}
    {data.data.total>20&&<CardActions><Button raised variant="outline" size="sm" disabled={page===0||locked} onClick={()=>setPage(page-1)}>{c.back}</Button><Button raised variant="outline" size="sm" disabled={(page+1)*20>=data.data.total||locked} onClick={()=>setPage(page+1)}>{c.next}</Button></CardActions>}
   </Card>}
   {signedIn&&!seller&&<Card as="section">
    <CardHead title={c.askTitle} description={c.askHint}/>
    <Textarea label={c.question} value={text} disabled={locked} onValueChange={value=>{setText(value);setMatches(null);setChecked('');}}/>
    {matches&&<div className="grid gap-2" data-matches><p className="bt-text font-semibold">{c.suggest}</p>{matches.length===0?<p className="bt-description">{c.noMatch}</p>:<><p className="bt-description">{c.count}: {formatNumber(matchTotal,locale)}</p>{matches.map(row=><div key={row.id} className="grid gap-1"><p className="bt-text" dir="auto">{row.question}</p><p className="bt-description" dir="auto">{row.answer}</p></div>)}</>}{matchTotal>20&&<CardActions><Button raised variant="outline" size="sm" disabled={locked||matchPage===0} onClick={()=>void suggest(matchPage-1)}>{c.back}</Button><Button raised variant="outline" size="sm" disabled={locked||(matchPage+1)*20>=matchTotal} onClick={()=>void suggest(matchPage+1)}>{c.next}</Button></CardActions>}</div>}
    <CardActions><Button raised variant={ready?'outline':'default'} disabled={locked||!valid(text)} onClick={()=>void suggest()}>{c.check}</Button><Button raised variant={ready?'default':'outline'} disabled={locked||!ready} onClick={()=>void send('ask')}>{c.send}</Button></CardActions>
   </Card>}
   {signedIn&&receipt&&receipt.state!=='published'&&<Card as="section">
    <Textarea label={c.reason} value={reason} onValueChange={setReason} disabled={locked}/>
    <CardActions><Button raised variant="outline" size="sm" disabled={locked||!valid(reason)} onClick={()=>void send('appeal',{id:receipt.question_id,revision:receipt.revision,question:'',answer:null,seller:''})}>{c.appeal}</Button></CardActions>
   </Card>}
   {signedIn&&moderator&&<Card as="section">
    <Input label={c.reference} value={reference} onValueChange={setReference} disabled={locked}/>
    <CardActions><Button raised variant="outline" size="sm" disabled={locked||!reference||reference.length>200} onClick={()=>void openReview()}>{c.review}</Button></CardActions>
   </Card>}
   <Dialog open={selected!==null} onOpenChange={open=>{if(!open){setSelected(null);setReview(null);}}}><DialogContent title={review?c.reviewTitle:seller?c.actions:c.reportTitle} closeLabel={c.close}>
    <p className="bt-text font-semibold" dir="auto">{selected?.question}</p>{selected?.answer&&<p className="bt-text" dir="auto">{selected.answer}</p>}{moderator&&<p className="bt-description">{c.reference}: <bdi>{selected?.id}</bdi></p>}
    {review&&<>{(['reports','appeals'] as const).map(kind=><div key={kind} className="grid gap-2"><p className="bt-text">{c[kind]}: {formatNumber(review[`${kind}_total`],locale)}</p><CardActions><Button raised variant="outline" size="sm" disabled={locked||review[`${kind}_page`]===0} onClick={()=>void openReview(kind==='reports'?review.reports_page-1:review.reports_page,kind==='appeals'?review.appeals_page-1:review.appeals_page)}>{c.back}</Button><Button raised variant="outline" size="sm" disabled={locked||(review[`${kind}_page`]+1)*20>=review[`${kind}_total`]} onClick={()=>void openReview(kind==='reports'?review.reports_page+1:review.reports_page,kind==='appeals'?review.appeals_page+1:review.appeals_page)}>{c.next}</Button></CardActions></div>)}{review.reports.map((r,i)=><p className="bt-text" dir="auto" key={`report-${i}`}>{r.reason}</p>)}{review.appeals.map((r,i)=><p className="bt-text" dir="auto" key={`appeal-${i}`}>{r.reason}</p>)}</>}
    {seller&&!review&&<><Textarea label={c.answer} value={answer} onValueChange={setAnswer} disabled={locked}/><CardActions><Button raised disabled={locked||!valid(answer)} onClick={()=>selected&&void send('answer',selected)}>{c.answerSend}</Button></CardActions>{status==='refused'&&<State kind="error" title={c.refused} body={c.refusedBody}/>}</>}
    <Textarea label={c.reason} value={reason} onValueChange={setReason} disabled={locked}/>
    <CardActions><Button raised variant="outline" size="sm" disabled={locked||!valid(reason)} onClick={()=>selected&&void send(review?'hide':'report',selected)}>{review?c.hide:c.report}</Button></CardActions>
   </DialogContent></Dialog>
  </>}
  {outcome&&<State kind={status==='held'||status==='done'?'empty':'error'} title={outcome[0]} body={outcome[1]} live>{status==='unavailable'&&retryRead&&<Button raised variant="outline" size="sm" disabled={locked} onClick={()=>void (retryRead==='suggest'?suggest(matchPage):openReview(reviewPages.reports,reviewPages.appeals))}>{c.retry}</Button>}{pending&&<Button raised variant="outline" size="sm" disabled={busy} onClick={()=>void send(pending.kind)}>{c.retry}</Button>}</State>}
 </>;
}
const keepsOwnDraft=()=>{};
export default function ListingQuestionsPage({initialListing:listing}:{initialListing?:string}){
 const locale=useLocale(),c=copy[locale==='ar'?'ar':'en'],session=useSession(),restore=useSessionState();
 return <PageFrame><PageHeader title={c.title} lead={c.lead} actions={listing?<ButtonLink raised variant="outline" size="sm" href={`/${locale}/watches/${encodeURIComponent(listing)}`}>{c.toWatch}</ButtonLink>:undefined}/><PageBody><div className="grid gap-4">
  {!listing&&<State title={c.pick} body={c.pickBody}><ButtonLink raised href={`/${locale}/watches`}>{c.browse}</ButtonLink></State>}
  {listing&&session&&<><ChosenWatch listing={listing}/><Questions key={`${session.access_fingerprint}:${listing}`} listing={listing} onPending={keepsOwnDraft} signedIn/></>}
  {listing&&!session&&(restore==='restoring'?<State kind="loading" title={c.loading}/>:restore==='unavailable'?<State kind="error" title={c.unavailable} body={c.loadFailed}><Button raised variant="outline" size="sm" onClick={()=>void refreshSession().catch(()=>null)}>{c.retry}</Button></State>:<SignInWall purpose="questions" listing={listing} next={`/questions?listing=${encodeURIComponent(listing)}`}/>)}
 </div></PageBody></PageFrame>;
}
