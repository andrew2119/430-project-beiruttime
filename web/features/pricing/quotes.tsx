'use client';
import { useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { Watch, Wrench } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { authenticatedRequest, useSession } from '@/features/identity/session';
import { Badge, Button, Card, CardHead, Facts, Input, Radio, State, formatDateTime, formatNumber } from '@beirut-time/ui/foundation';
import type { Locale } from '@beirut-time/i18n';
import type { Quote, QuoteInput, QuotePage } from '@contracts/contracts-pricing/quotes';
import { command, Desk, Failure, Loading, PrivateGate, useCopy } from './shared';
import { money, parseMinor, parseRevision, validReference } from './money';
import { stableOperation } from './quote-commands';
const base='/api/web/v1/pricing/v1/quotes';
const when=(value:string,locale:Locale)=>formatDateTime(value,locale);

/** The exact amounts of one preview; the seller lines show only to the side that owns them. */
export function QuoteFees({quote,seller=true}:{quote:Quote;seller?:boolean}) {
  const {locale,t}=useCopy();
  const rows=([['price_minor',t.base],['buyer_fee_minor',t.buyerFee],['shipping_minor',t.shipping],['tax_minor',t.tax],['payable_minor',t.payable],['seller_commission_minor',t.sellerCommission],['seller_net_minor',t.sellerNet]] as const).filter(([field])=>seller||(field!=='seller_commission_minor'&&field!=='seller_net_minor'));
  return <div className="l14-stack">
    <div className="l14-row"><Badge>{t.sample}</Badge>{quote.source_verified&&<Badge tone="success">{t.verifiedSource}</Badge>}</div>
    <dl className="l14-fees">{rows.map(([field,label])=><div key={field} className={field==='payable_minor'?'l14-total':undefined}><dt>{label}</dt><dd><bdi dir="ltr">{money(quote[field],quote.currency,locale)}</bdi></dd></div>)}</dl>
    {seller&&<p className="l14-copy">{t.commissionBasis}</p>}
    <p className="l14-copy">{t.expires}: <time dateTime={quote.expires_at}>{when(quote.expires_at,locale)}</time></p>
  </div>;
}
/* The worked examples in cents; Help's fee and job articles publish the same figures. */
const WATCH={price:500000,buyerFee:15000,buyerPays:515000,commission:25000,sellerReceives:475000} as const;
const JOB={price:500000,customerPays:500000,platformFee:25000,businessReceives:475000} as const;
/** One kind of deal: who pays what, in dollars, and the terms that stay after acceptance. */
function FeeCard({id,icon,title,rules,amounts,terms,help,anchor}:{id:string;icon:typeof Watch;title:string;rules:string[];amounts:[string,number,boolean?][];terms:string;help:string;anchor:string}) {
  const {locale,t}=useCopy();
  return <Card as="article" className="l14-fee-card" aria-labelledby={id}>
    <CardHead id={id} icon={icon} title={title}/>
    <div className="l14-fee-rules">{rules.map(rule=><p key={rule} className="bt-text">{rule}</p>)}</div>
    <div className="l14-fee-example">
      <p className="bt-description">{t.feeExampleTitle}</p>
      <Facts aria-label={`${title}: ${t.feeExampleTitle}`} items={amounts.map(([label,minor,total])=>({label,value:<bdi dir="ltr" className={total?'l14-fee-total':undefined}>{money(minor,'USD',locale)}</bdi>}))}/>
    </div>
    <p className="bt-text">{terms}</p>
    <p className="bt-text">{t.feeFixed}</p>
    <p className="bt-text"><Link className="l14-help" href={`/${locale}/help#${anchor}`}>{help}</Link></p>
  </Card>;
}
/** The public rules every visitor sees before the sign-in wall: a watch sale and a job. */
function FeeRules() {
  const {t}=useCopy();
  return <div className="l14-fee-rule">
    <FeeCard id="fee-rule-watch" icon={Watch} title={t.feeRuleTitle} rules={[t.feeRule,t.feeSellerRule]} terms={t.feeKept} help={t.feeHelp} anchor="help-fees"
      amounts={[[t.feeWatchPrice,WATCH.price],[t.feeBuyerFee,WATCH.buyerFee],[t.feeBuyerPays,WATCH.buyerPays,true],[t.feeSellerFee,WATCH.commission],[t.feeSellerReceives,WATCH.sellerReceives,true]]}/>
    <FeeCard id="fee-rule-job" icon={Wrench} title={t.feeJobTitle} rules={[t.feeJobCustomerRule,t.feeJobRule]} terms={t.feeJobKept} help={t.feeJobHelp} anchor="help-jobs"
      amounts={[[t.feeJobPrice,JOB.price],[t.feeCustomerPays,JOB.customerPays,true],[t.feePlatformFee,JOB.platformFee],[t.feeBusinessReceives,JOB.businessReceives,true]]}/>
  </div>;
}
function Choice<T extends string>({name,legend,value,options,onChange}:{name:string;legend:string;value:T;options:{value:T;label:string}[];onChange:(value:T)=>void}) {
  return <fieldset className="l14-scope"><legend className="bt-text">{legend}</legend>{options.map(option=><Radio key={option.value} name={name} value={option.value} label={option.label} checked={value===option.value} onCheckedChange={checked=>{if(checked)onChange(option.value);}}/>)}</fieldset>;
}
function Prices({initialId}:{initialId?:string}) {
  const session=useSession()!,{locale,t}=useCopy(),client=useQueryClient();
  const scope=session.access_fingerprint;
  const [subject,setSubject]=useState(''),[revision,setRevision]=useState('1'),[amount,setAmount]=useState('5000.00'),[purpose,setPurpose]=useState<QuoteInput['purpose']>('purchase'),[source,setSource]=useState<NonNullable<QuoteInput['source']>>('sample');
  const [page,setPage]=useState(1);
  const [selected,setSelected]=useState<string|undefined>(initialId),[localError,setLocalError]=useState<unknown>(null);
  const operation=useRef(new Map<string,string>()),reviewKeys=useRef(new Map<string,string>());
  const history=useQuery({queryKey:['l07',scope,'quotes',page],queryFn:({signal})=>authenticatedRequest<QuotePage>(`${base}?page=${page}`,{signal})});
  const detail=useQuery({queryKey:['l07',scope,'quote',selected],queryFn:({signal})=>authenticatedRequest<Quote>(`${base}/${selected}`,{signal}),enabled:!!selected});
  const create=useMutation({mutationFn:async(body:QuoteInput)=>{
    return authenticatedRequest<Quote>(base,command(body,stableOperation(operation.current,body)));
  },onSuccess:(quote,body)=>{operation.current.delete(JSON.stringify(body));setSelected(quote.id);client.setQueryData(['l07',scope,'quote',quote.id],quote);void client.invalidateQueries({queryKey:['l07',scope,'quotes']});}});
  const review=useMutation({mutationFn:async(quote:Quote)=>{
    if(!reviewKeys.current.has(quote.id)) reviewKeys.current.set(quote.id,crypto.randomUUID());
    const body:QuoteInput&{quote_revision:number;payable_minor:number}={subject_id:quote.subject_id,subject_revision:quote.subject_revision,purpose:quote.purpose,currency:quote.currency,price_minor:quote.price_minor,schedule_id:quote.schedule_id,source:quote.source??'sample',quote_revision:quote.revision,payable_minor:quote.payable_minor};
    return authenticatedRequest<Quote>(`${base}/${quote.id}/review`,command(body,reviewKeys.current.get(quote.id)!));
  },onSuccess:quote=>{client.setQueryData(['l07',scope,'quote',quote.id],quote);void client.invalidateQueries({queryKey:['l07',scope,'quotes']});}});
  const submit=(event:FormEvent)=>{event.preventDefault();setLocalError(null);try {if(!validReference(subject.trim())) throw new Error('invalidReference');create.mutate({subject_id:subject.trim(),subject_revision:parseRevision(revision),price_minor:parseMinor(amount,'USD'),currency:'USD',purpose,source,schedule_id:'usd-v2'});}catch(error){setLocalError(error);}};
  const data=history.data,pages=data?Math.max(1,Math.ceil(data.total/data.page_size)):1;
  return <>
    <p className="bt-text l14-note">{t.sampleInfo}</p>
    <div className="l14-grid">
      <Card className="l14-stack"><h2 className="bt-heading">{t.createQuote}</h2>
        <form className="l14-form" noValidate onSubmit={submit}>
          <Choice name="quote-source" legend={t.source} value={source} onChange={value=>{setSource(value);if(value==='listing')setPurpose('purchase');}} options={[{value:'sample',label:t.sampleSource},{value:'listing',label:t.listingSource}]}/>
          <Input name="subject" label={t.subject} required autoComplete="off" value={subject} onValueChange={setSubject}/>
          <Input name="subject_revision" label={t.subjectRevision} required inputMode="numeric" value={revision} onValueChange={setRevision}/>
          <Choice name="quote-purpose" legend={t.purpose} value={purpose} onChange={value=>{setPurpose(value);if(value!=='purchase')setSource('sample');}} options={(['purchase','offer','bid'] as const).map(p=>({value:p,label:t[p]}))}/>
          <Input name="price" label={t.price} required inputMode="decimal" autoComplete="off" value={amount} onValueChange={setAmount}/>
          <div className="l14-actions"><Button raised type="submit" busy={create.isPending}>{create.isPending?t.working:t.createQuote}</Button></div>
        </form>
        <p className="l14-copy">{t.notBinding}</p>
        <Failure error={localError||create.error}/>
      </Card>
      <Card className="l14-stack"><h2 className="bt-heading">{t.viewQuote}</h2>
        {detail.data?<>
          <QuoteFees quote={detail.data}/>
          <p className="l14-copy">{t.notBinding}</p>
          {detail.data.reviewed_at?<p className="bt-text" role="status">{t.reviewed}</p>:<div className="l14-actions"><Button raised variant="outline" busy={review.isPending} onClick={()=>review.mutate(detail.data!)}>{t.reviewQuote}</Button></div>}
          <Failure error={review.error} retry={()=>review.mutate(detail.data!)}/>
        </>:detail.isFetching?<Loading/>:detail.isError?null:<State title={t.viewQuote} body={t.quoteMissing} headingLevel={3}/>}
        <Failure error={detail.error} retry={()=>void detail.refetch()}/>
      </Card>
    </div>
    <section className="l14-stack" aria-labelledby="price-history"><h2 id="price-history" className="bt-heading">{t.history}</h2>
      {data&&<p className="bt-text" role="status">{t.quoteCount}: {formatNumber(data.total,locale)}</p>}
      {history.isPending?<Loading/>:<Failure error={history.error} retry={()=>void history.refetch()}/>}
      {history.isSuccess&&(data!.items.length===0?<State title={t.history} body={t.emptyQuotes} headingLevel={3}/>:<ul className="l14-lines">{data!.items.map(quote=><li key={quote.id} className="l14-line"><div className="l14-row"><strong><bdi dir="ltr">{money(quote.payable_minor,quote.currency,locale)}</bdi></strong><span className="l14-copy">{({purchase:t.purchase,offer:t.offer,bid:t.bid,business_quote:t.business_quote} as Record<string,string>)[quote.purpose]??t.purchase} · <time dateTime={quote.created_at}>{when(quote.created_at,locale)}</time></span><Button raised variant="ghost" onClick={()=>{setSelected(quote.id);review.reset();}}>{t.viewQuote}</Button></div></li>)}</ul>)}
      {data&&data.total>data.page_size&&<div className="l14-actions"><Button raised variant="outline" disabled={page===1||history.isFetching} onClick={()=>setPage(current=>current-1)}>{t.previous}</Button><span className="bt-text">{t.page} {formatNumber(page,locale)} / {formatNumber(pages,locale)}</span><Button raised variant="outline" disabled={page>=pages||history.isFetching} onClick={()=>setPage(current=>current+1)}>{t.next}</Button></div>}
    </section>
  </>;
}
export default function PricingPage({initialId}:{initialId?:string}) {
  const {t}=useCopy(),session=useSession();
  const next=initialId?`/prices?${new URLSearchParams({quote_id:initialId})}`:'/prices';
  return <Desk title={t.pricesTitle} intro={t.pricesIntro} current="prices" before={<FeeRules/>}><PrivateGate purpose="prices" next={next}>{session&&<Prices key={session.access_fingerprint} initialId={initialId}/>}</PrivateGate></Desk>;
}
