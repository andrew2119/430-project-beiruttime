'use client';
import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { retainQuoteContent, quoteCanDecide } from './review-state';
import { ApiError } from '@/lib/api/client';
import { authenticatedRequest, useSession } from '@/features/identity/session';
import { Badge, Button, ButtonLink, Card, Checkbox, Input, State, Textarea, Figure, Verbatim, formatNumber } from '@beirut-time/ui/foundation';
import { normalizeDigits } from '@beirut-time/i18n';
import type { AssessedQuote, Amounts, QuoteContext } from '@contracts/contracts-pricing/quotes/assessed';
import { money, parseMinor } from '@/features/pricing/money';
import { selectedAmounts } from '@/features/pricing/assessed-amounts';
import { lineLabel } from '@/features/pricing/builtin-line';
import { quoteDecision, savedLine, stableOperation, unconfirmedWrite } from '@/features/pricing/quote-commands';
import { ChosenCustomers, QuoteDesk, QuoteGate, QuoteLoading, QuoteRefresh, QuoteScope, QuoteFailure, SamplePolicy, fill, returnPath, useQuoteCopy, useQuoteScope, quoteBase, post, expiry } from '@/features/pricing/quote-shared';

type Kind='brand';
type DecisionAttempt={action:'accept'|'decline';body:ReturnType<typeof quoteDecision>;key:string};
type PendingDecision=DecisionAttempt&{quoteId:string;uncertain:boolean};
const tone=(state:string)=>state==='accepted'?'success':state==='issued'?'neutral':'warning';
export function AmountReview({amounts,currency,policyRevision=2}:{amounts:Amounts;currency:'USD';policyRevision?:number}){
 const {locale,t}=useQuoteCopy();return <dl className="l14-fees">{([['parts_minor',t.parts],['labor_minor',t.labor],['assessment_fee_minor',t.assessment],['platform_fee_minor',policyRevision===2?t.businessFee:t.platformFee],['payable_minor',t.total],['seller_net_minor',policyRevision===2?t.businessNet:t.net]] as const).map(([field,label])=><div key={field} className={field==='payable_minor'?'l14-total':undefined}><dt>{label}</dt><dd><Figure>{money(amounts[field],currency,locale)}</Figure></dd></div>)}</dl>;
}
/** One support request per exact quote version; the request is sent once even when retried. */
function Support({quote,suffix}:{quote:Pick<AssessedQuote,'id'|'revision'|'terms_digest'>;suffix:string}){
 const {t}=useQuoteCopy(),operationKey=`brand-quote-support-${quote.id}-${quote.revision}`;
 const save=useMutation({mutationFn:()=>authenticatedRequest(`${quoteBase}/brand-quotes/${quote.id}/support${suffix}`,post({quote_revision:quote.revision,terms_digest:quote.terms_digest},operationKey))});
 return <section id={`quote-support-${quote.id}`} className="l14-stack"><h3 className="bt-heading">{t.contactSupport}</h3>
  <div className="l14-actions"><Button raised variant="outline" busy={save.isPending} disabled={save.isSuccess} onClick={()=>save.mutate()}>{save.isPending?t.working:t.supportSend}</Button></div>
  {save.isSuccess&&<p className="bt-text" role="status">{t.supportPending}</p>}
  <QuoteFailure write error={save.error} retry={()=>save.mutate()}/>
 </section>;
}
function Review({quote,personal,suffix,onSaved,blocked,saving,decided,onPending,onResolved,onDecided}:{quote:AssessedQuote;personal:boolean;suffix:string;onSaved:()=>void;blocked:boolean;saving:boolean;decided:boolean;onPending:(command:PendingDecision)=>void;onResolved:(key:string)=>void;onDecided:(quoteId:string,revision:number)=>void}){
 const {locale,t}=useQuoteCopy(),[selected,setSelected]=useState(quote.decision?.selected_line_ids??quote.lines.filter(line=>line.mandatory).map(line=>line.id)),[consent,setConsent]=useState(false),keys=useRef(new Map<string,string>());
 const [assessmentAccepted,setAssessmentAccepted]=useState(quote.decision?.accepted_fee_lines?.assessment??false),[returnAccepted,setReturnAccepted]=useState(quote.decision?.accepted_fee_lines?.return_transport??false);
 const totals=selectedAmounts(quote,selected),canDecide=quoteCanDecide(personal,quote.policy.revision,quote.state)&&!blocked&&!decided;
 const attempt=useRef<DecisionAttempt|null>(null);
 const save=useMutation({mutationFn:async(action:'accept'|'decline')=>{
  if(!attempt.current){const body=quoteDecision(quote,action,selected,assessmentAccepted,returnAccepted);attempt.current={action,body,key:stableOperation(keys.current,[action,body])};}
  const command=attempt.current;onPending({...command,quoteId:quote.id,uncertain:false});
  return authenticatedRequest(`${quoteBase}/${quote.kind}-quotes/${quote.id}/${command.action}${suffix}`,post(command.body,command.key));
 },onSuccess:reply=>{const action=attempt.current?.action;if(attempt.current)onResolved(attempt.current.key);attempt.current=null;setConsent(false);
  // Said from the server's own reply, so a re-read that lags behind cannot take it back.
  if(action==='accept'&&(reply as {quote?:{state?:string}}|undefined)?.quote?.state==='accepted')onDecided(quote.id,(reply as {quote?:{revision?:number}}).quote?.revision??quote.revision);
  onSaved();},onError:error=>{if(attempt.current){if(unconfirmedWrite(error))onPending({...attempt.current,quoteId:quote.id,uncertain:true});else{onResolved(attempt.current.key);attempt.current=null;onSaved();}}}});
 const locked=save.isPending||unconfirmedWrite(save.error)||blocked;
 const status=quote.state;
 return <Card className="l14-stack">
  <div className="l14-row"><h2 className="bt-heading">{quote.kind==='brand'?t.brandQuotes:t.repairQuotes}</h2><Badge tone={tone(status)}>{t[status]}</Badge></div>
  <p className="bt-text l14-terms"><bdi>{quote.diagnosis}</bdi></p>
  <ul className="l14-lines">{quote.lines.map(line=><li className="l14-line" key={line.id}>
   <Checkbox label={`${lineLabel(t,line)} · ${line.mandatory?t.mandatory:t.optional}`} checked={selected.includes(line.id)} disabled={!canDecide||line.mandatory||locked} onCheckedChange={checked=>{setConsent(false);setSelected(current=>checked?[...current,line.id]:current.filter(id=>id!==line.id));}}/>
   <div className="l14-row"><span className="l14-copy">{line.kind==='part'?t.parts:t.labor}</span><Figure>{money(line.amount_minor,quote.currency,locale)}</Figure></div>
   {line.part_reference&&<p className="l14-copy"><Verbatim>{line.part_reference}</Verbatim></p>}
  </li>)}</ul>
  <AmountReview amounts={quote.decision?.amounts&&status==='accepted'?quote.decision.amounts:totals} currency={quote.currency} policyRevision={quote.policy.revision}/>
  <p className="bt-text">{t.returnFee}: <Figure>{money(quote.return_fee_minor,quote.currency,locale)}</Figure></p>
  <h3 className="bt-heading">{t.warranty}</h3><p className="bt-text l14-terms"><bdi>{quote.warranty_terms}</bdi></p>
  <h3 className="bt-heading">{t.modifications}</h3><p className="bt-text l14-terms"><bdi>{quote.modification_terms}</bdi></p>
  <p className="bt-text">{t.indicative}: <Figure>{money(quote.indicative_min_minor,quote.currency,locale)} - {money(quote.indicative_max_minor,quote.currency,locale)}</Figure></p>
  <p className="bt-text l14-terms"><bdi>{quote.indicative_basis}</bdi></p>
  <p className="bt-text">{t.days}: <Figure>{formatNumber(quote.lead_time_days,locale)}</Figure></p>
  {status==='accepted'?<p className="l14-copy">{t.frozenEconomics}</p>:<p className="l14-copy">{t.expires}: <bdi>{expiry(quote.expires_at,locale)}</bdi></p>}
  <p className="l14-copy">{quote.policy.revision===2?t.jobFeeTerms:t.legacyReadonly}</p>
  {personal&&<div className="l14-actions"><ButtonLink raised variant="ghost" href={`#quote-support-${quote.id}`}>{t.contactSupport}</ButtonLink></div>}
  {canDecide&&<>
   {quote.assessment_fee_minor>0&&<Checkbox label={t.acceptAssessmentFee} disabled={locked} checked={assessmentAccepted} onCheckedChange={checked=>{setAssessmentAccepted(checked);setConsent(false);}}/>}
   {quote.return_fee_minor>0&&<Checkbox label={t.acceptReturnFee} disabled={locked} checked={returnAccepted} onCheckedChange={checked=>{setReturnAccepted(checked);setConsent(false);}}/>}
   <Checkbox label={t.termsConsent} disabled={locked} checked={consent} onCheckedChange={setConsent}/>
   <div className="l14-actions"><Button raised busy={save.isPending&&save.variables==='accept'} disabled={!consent||!selected.length||(quote.assessment_fee_minor>0&&!assessmentAccepted)||locked} onClick={()=>save.mutate('accept')}>{t.accept}</Button><Button raised variant="outline" busy={save.isPending&&save.variables==='decline'} disabled={locked} onClick={()=>save.mutate('decline')}>{t.decline}</Button></div>
  </>}
  {saving&&<p className="bt-text" role="status">{t.working}</p>}
  {decided&&<p className="bt-text" role="status">{t.decisionAccepted}</p>}
  <QuoteFailure write error={save.error} retry={()=>{if(attempt.current)save.mutate(attempt.current.action);else onSaved();}}/>
  {personal&&<Support quote={quote} suffix={suffix}/>}
 </Card>;
}
const zeroMinor=(value:string,currency:'USD')=>/^0(?:\.0{1,2})?$/.test(normalizeDigits(value).trim())?0:parseMinor(value,currency);
export function Issue({kind,contextQuery,suffix,onSaved}:{kind:Kind;contextQuery:string;suffix:string;onSaved:()=>void}){
 const {locale,t}=useQuoteCopy(),[fields,setFields]=useState<Record<string,string>>({assessment:'0',returnFee:'0',lead:'0',min:'0',max:'0',warranty:'',modifications:'',basis:''}),keys=useRef(new Map<string,string>());
 const session=useSession();
 const attempt=useRef<{body:unknown;key:string}|null>(null);
 const context=useQuery({queryKey:['l14',session?.access_fingerprint,kind,'context',contextQuery,suffix],queryFn:({signal})=>authenticatedRequest<QuoteContext>(`${quoteBase}/${kind}-quotes/context?${contextQuery}${suffix?'&'+suffix.slice(1):''}`,{signal})});
 const showContext=retainQuoteContent(!!context.data,context.isError,context.error instanceof ApiError?context.error.status:undefined);
 const contextReady=!!context.data&&!context.isError&&!context.isFetching;
 const save=useMutation({mutationFn:async()=>{
  if(!contextReady)throw context.error??new ApiError(503,'unavailable','');
  if(attempt.current)return authenticatedRequest(`${quoteBase}/${kind}-quotes${suffix}`,post(attempt.current.body,attempt.current.key));
  const c=context.data!;const lead=Number(normalizeDigits(fields.lead));
  if(!Number.isInteger(lead)||lead<0||lead>730)throw new Error('invalidFields');
  const body={source_id:c.source_id,source_revision:c.source_revision,assessment_id:c.assessment_id,assessment_revision:c.assessment_revision,currency:c.currency,lines:c.lines.map(line=>({...line,amount_minor:zeroMinor(fields[line.id]??'',c.currency)})),assessment_fee_minor:zeroMinor(fields.assessment,c.currency),return_fee_minor:zeroMinor(fields.returnFee,c.currency),warranty_terms:fields.warranty,modification_terms:fields.modifications,indicative_min_minor:zeroMinor(fields.min,c.currency),indicative_max_minor:zeroMinor(fields.max,c.currency),indicative_basis:fields.basis,lead_time_days:lead,schedule_id:'usd-job-v2'};
  // Locale changes preserve both the typed fields and the original operation.
  attempt.current={body,key:stableOperation(keys.current,body)};
  return authenticatedRequest(`${quoteBase}/${kind}-quotes${suffix}`,post(body,attempt.current.key));
 },onSuccess:onSaved,onError:error=>{if(!unconfirmedWrite(error))attempt.current=null;}});
 // An unconfirmed issue outranks a failed re-read: the page must not say nothing changed.
 const unsure=unconfirmedWrite(save.error);
 const locked=!contextReady||save.isPending||save.isSuccess||unsure;
 const set=(id:string)=>(value:string)=>setFields(current=>({...current,[id]:value}));
 const amount=(id:string,label:string)=><Input key={id} name={`quote-${id}`} label={label} disabled={locked} required inputMode="decimal" autoComplete="off" value={fields[id]??''} onValueChange={set(id)}/>;
 const terms=(id:string,label:string)=><Textarea key={id} name={`quote-${id}`} label={label} disabled={locked} required value={fields[id]??''} onValueChange={set(id)}/>;
 // A quote already standing for this exact assessment is shown as sent, never offered a second send.
 const standing=showContext&&!save.isSuccess?context.data?.current_quote:null;
 return <Card className="l14-stack"><h2 className="bt-heading">{standing?t.quoteSentTitle:t.issue}</h2>
  {context.isPending?<QuoteLoading/>:standing?<><p className="bt-text" role="status">{fill(standing.state==='accepted'?t.quoteSentAccepted:t.quoteSentIssued,{revision:formatNumber(standing.revision,locale)})}</p>{standing.state==='issued'&&<div className="l14-actions"><Button raised variant="outline" busy={context.isFetching} onClick={()=>void context.refetch()}>{t.refresh}</Button></div>}</>:showContext&&context.data&&<form className="l14-form" onSubmit={event=>{event.preventDefault();save.mutate();}}>
   <p className="bt-text l14-terms"><bdi>{context.data.diagnosis}</bdi></p>
   <p className="l14-copy">{t.usdAmount} · {t.validFor}</p>
   {context.data.lines.map(line=>amount(line.id,lineLabel(t,line)))}
   <div className="l14-pair">{amount('assessment',t.assessment)}{amount('returnFee',t.returnFee)}{amount('min',`${t.indicative} · ${t.minimum}`)}{amount('max',`${t.indicative} · ${t.maximum}`)}<Input name="quote-lead" label={t.days} disabled={locked} required inputMode="numeric" autoComplete="off" value={fields.lead??''} onValueChange={set('lead')}/></div>
   {terms('warranty',t.warranty)}{terms('modifications',t.modifications)}{terms('basis',t.indicative)}
   <div className="l14-actions"><Button raised type="submit" busy={save.isPending} disabled={locked}>{t.issue}</Button>{save.isSuccess&&<Button raised variant="outline" onClick={()=>{keys.current.clear();attempt.current=null;save.reset();}}>{t.freshPreview}</Button>}</div>
  </form>}
  {save.isSuccess&&<p className="bt-text" role="status">{savedLine(t,save.data)}</p>}
  <QuoteFailure write={unsure||!context.error} error={unsure?save.error:context.error||save.error} retry={()=>{if(contextReady&&attempt.current)save.mutate();else void context.refetch();}}/>
 </Card>;
}
function Workspace({kind,contextQuery}:{kind:Kind;contextQuery?:string}){
 const {scope,organization,setOrganization,suffix}=useQuoteScope();
 return <><QuoteScope value={organization} onChange={setOrganization}/><ScopedWorkspace key={scope} scope={scope} organization={organization} suffix={suffix} kind={kind} contextQuery={contextQuery}/></>;
}
function ScopedWorkspace({scope,organization,suffix,kind,contextQuery}:{scope:string;organization:string;suffix:string;kind:Kind;contextQuery?:string}){
 const {locale,t}=useQuoteCopy(),cache=useQueryClient();
 const [pending,setPending]=useState<PendingDecision|null>(null);
 const [page,setPage]=useState(1);
 // Quote revisions (id:revision) whose acceptance the server confirmed in its reply; kept here because the card is replaced when its state changes, and a later revision is a new card.
 const [decided,setDecided]=useState<Record<string,true>>({});
 const rows=useQuery({queryKey:['l14',scope,kind,page],queryFn:({signal})=>authenticatedRequest<{items:AssessedQuote[];unavailable:{quote_id:string;code:string;revision?:number;terms_digest?:string}[];total:number;page:number;page_size:number}>(`${quoteBase}/${kind}-quotes${suffix}${suffix?'&':'?'}page=${page}&page_size=10`,{signal})});
 const showContent=retainQuoteContent(!!rows.data,rows.isError,rows.error instanceof ApiError?rows.error.status:undefined);
 const refresh=()=>void cache.invalidateQueries({queryKey:['l14',scope,kind]});
 const resolve=(key:string)=>setPending(current=>current?.key===key?null:current);
 const recover=useMutation({mutationFn:async(command:PendingDecision)=>authenticatedRequest(`${quoteBase}/brand-quotes/${command.quoteId}/${command.action}${suffix}`,post(command.body,command.key)),onSuccess:(_result,command)=>{resolve(command.key);refresh();},onError:(error,command)=>{if(!unconfirmedWrite(error)){resolve(command.key);refresh();}}});
 const pages=rows.data?Math.max(1,Math.ceil(rows.data.total/rows.data.page_size)):1;
 // A business view has its own section for customers who chose it, so it never shows the buyer's empty list.
 const empty=organization?null:<State title={t.empty} body={t.emptyBody}><ButtonLink raised href={`/${locale}/custom-requests`}>{t.emptyBrandAction}</ButtonLink></State>;
 return <>
  <SamplePolicy/>
  {pending&&<Card className="l14-stack"><p className="bt-text" role="status">{pending.uncertain?t.resultPending:t.working}</p>{pending.uncertain&&<div className="l14-actions"><Button raised busy={recover.isPending} onClick={()=>recover.mutate(pending)}>{t.retry}</Button></div>}</Card>}
  {organization&&contextQuery&&<Issue key={`${scope}:${contextQuery}`} kind={kind} contextQuery={contextQuery} suffix={suffix} onSaved={refresh}/>}
  <QuoteFailure error={rows.error} retry={refresh}/>
  {organization&&showContent&&<ChosenCustomers organization={organization}/>}
  {showContent&&!!rows.data?.items.length&&!rows.data.unavailable.length&&<div className="l14-actions"><QuoteRefresh busy={rows.isFetching} onRefresh={()=>void cache.invalidateQueries({queryKey:['l14']})}/></div>}
  {rows.isPending?<QuoteLoading/>:!showContent?null:rows.data?.total===0?empty:<div className="l14-grid">{rows.data?.items.map(quote=><Review key={`${scope}:${quote.id}:${quote.revision}:${quote.state}`} quote={quote} personal={!organization} suffix={suffix} onSaved={refresh} blocked={!!pending||rows.isError} saving={!!pending&&!pending.uncertain&&pending.quoteId===quote.id} decided={!!decided[`${quote.id}:${quote.revision}`]} onPending={setPending} onResolved={resolve} onDecided={(id,revision)=>setDecided(current=>({...current,[`${id}:${revision}`]:true}))}/>)}</div>}
  {showContent&&!!rows.data?.unavailable.length&&<Card className="l14-stack"><State kind="error" title={t.conflictTitle} body={t.conflict}/>{!organization&&rows.data?.unavailable.map(row=>row.revision&&row.terms_digest?<Support key={row.quote_id} quote={{id:row.quote_id,revision:row.revision,terms_digest:row.terms_digest}} suffix={suffix}/>:null)}<div className="l14-actions"><Button raised variant="outline" busy={rows.isFetching} onClick={refresh}>{t.refresh}</Button></div></Card>}
  {showContent&&rows.data&&rows.data.total>0&&<nav aria-label={fill(t.page,{page:String(page),pages:String(pages)})} className="l14-row"><Button raised variant="outline" disabled={!!pending||page<=1||rows.isFetching} onClick={()=>setPage(value=>value-1)}>{t.previous}</Button><span className="l14-copy" aria-live="polite">{fill(t.page,{page:String(page),pages:String(pages)})}</span><Button raised variant="outline" disabled={!!pending||page>=pages||rows.isFetching} onClick={()=>setPage(value=>value+1)}>{t.next}</Button></nav>}
 </>;
}
export default function AssessedPage({kind,contextQuery}:{kind:Kind;contextQuery?:string}){const session=useSession();return <QuoteDesk kind={`${kind}-quotes`}><QuoteGate next={returnPath(`/${kind}-quotes`,contextQuery??'')}>{session&&<Workspace key={session.access_fingerprint} kind={kind} contextQuery={contextQuery}/>}</QuoteGate></QuoteDesk>;}
