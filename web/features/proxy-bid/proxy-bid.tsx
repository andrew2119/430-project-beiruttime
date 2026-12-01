'use client';
import { labSignal } from '@/features/lab/signal';
import {useCallback,useEffect,useRef,useState,type ReactNode} from 'react';
import { Gavel, WifiOff } from 'lucide-react';
import {usePathname} from 'next/navigation';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {Button,ButtonLink,Card,CardHead,Dialog,DialogContent,Input,RowSkeleton,State, Figure, Verbatim, verbatim} from '@beirut-time/ui/foundation';
import type {SlotContext} from '@/registry-types';
import {ApiError} from '@/lib/api/client';
import {amountText,bidMoney,takesBids} from '@/features/auction-management/api';
import {BID_AGAIN,listingAuctionQuery,rememberSentBid,type BidAgain} from '@/features/auction-management/bid-slot';
import bidEn from '@/features/auction-management/en.json';
import bidAr from '@/features/auction-management/ar.json';
import {watchRead} from '@/features/discovery/reads';
import {usePageRead} from '@/lib/page-speed/read';
import {PublicPhoto} from '@/features/discovery/photo';
import discoveryEn from '@/features/discovery/en.json';
import discoveryAr from '@/features/discovery/ar.json';
import LiveAuction from '@/features/live-bids/live-auction';
import {refreshSession,signInHref,useBuyerSession} from './session';
import {previewMaximum,reviewMaximum,sendMaximum,type MaximumIntent,type MaximumQuote} from './maximum-api';
import {parseMaximum} from './money';
import en from './en.json';
import ar from './ar.json';

/** A definite refusal ends the attempt; anything else keeps the exact request for an explicit retry. */
export function sendFailure(error:unknown):'sampleReserved'|'stale'|'denied'|'uncertain' {
  if(!(error instanceof ApiError)) return 'uncertain';
  if(error.code==='sample_lot_reserved') return 'sampleReserved';
  if([409,412].includes(error.status)) return 'stale';
  return [400,401,403,404,422].includes(error.status)?'denied':'uncertain';
}

/** The history receipts one accepted submission wrote. */
type Receipts={after:number;through:number};
/** A submission the service has not confirmed, kept by the surrounding page so a reopened dialog retries the same request. */
export type Unconfirmed={auctionId:string;intent:MaximumIntent;review:{key:string;quote:MaximumQuote;acknowledged:boolean};value:string};
type FormProps={auctionId:string;revision:number;currency:'USD'|'LBP';locale:'en'|'ar';onRefresh:()=>void;signInNext?:string;getQuote?:(amount:number,signal:AbortSignal)=>Promise<MaximumQuote>;
  /** The history receipt the auction had reached at this revision. */
  sequence?:number;
  /** The sale is held: the auction accepts no new maximum, though an unconfirmed one can still be retried. */
  held?:boolean;
  /** The maximum the auction accepted, with the price it answered with and the history receipts it wrote. */
  onSaved?:(amount:number,price?:number,receipts?:Receipts)=>void;
  /** True while a submission is on its way, so a surrounding dialog stays open for the answer. */
  onSendingChange?:(sending:boolean)=>void;
  unconfirmed?:Unconfirmed|null;
  onUnconfirmed?:(submission:Unconfirmed|null)=>void;
  /** Where "Bid again" has no other bid field, the listing whose next minimum it fills in here. */
  bidAgainFor?:string;
  initialValue?:string;
  /** Inside a dialog that carries the title, so without a card of its own. */
  bare?:boolean;
  footer?:ReactNode};
/** The refusals that are about the amount itself; each says its reason beside the field. */
const AMOUNT_REFUSALS=['bid_too_low','maximum_must_increase','bid_amount_limit'] as const;
const amountRefusal=(code?:string)=>AMOUNT_REFUSALS.find(reason=>reason===code);
/** Milliseconds left until an instant, and not a number for an unreadable one. Read only while answering a submission. */
const msUntil=(instant:string)=>Date.parse(instant)-Date.now();
type FormState='idle'|'quoting'|'quoted'|'quoteUnavailable'|'quoteExpired'|'sending'|'acknowledged'|'invalidAmount'|(typeof AMOUNT_REFUSALS)[number]|'denied'|'sampleReserved'|'stale'|'uncertain'|'offline';
/** Placeholder rows that still say what is being waited for. */
function Waiting({label}:{label:string}) {
  return <div role="status" aria-label={label}><RowSkeleton media="none"/><span className="bt-sr-only">{label}</span></div>;
}
export function MaximumForm(props:FormProps) {
  const session=useBuyerSession();
  return <MaximumFormForBuyer key={`${session.fingerprint}:${props.auctionId}`} form={props} session={session}/>;
}
function MaximumFormForBuyer({form,session}:{form:FormProps;session:ReturnType<typeof useBuyerSession>}) {
  const {auctionId,revision,sequence,held,currency,locale,onRefresh,getQuote,signInNext,onSaved,onSendingChange,onUnconfirmed,bidAgainFor,initialValue,bare,footer}=form;
  const t=locale==='ar'?ar:en,bidCopy=locale==='ar'?bidAr:bidEn;
  const kept=form.unconfirmed&&form.unconfirmed.auctionId===auctionId&&form.unconfirmed.intent.owner===session.fingerprint?form.unconfirmed:null;
  const [value,setValue]=useState(kept?.value??initialValue??''),[savedQuote,setQuote]=useState<MaximumQuote|null>(kept?.review.quote??null);
  const quote=savedQuote?.auction_revision===revision?savedQuote:null;
  const [state,setState]=useState<FormState>(kept?'uncertain':'idle');
  const [focusOn,setFocusOn]=useState<{control:'field'|'submit'}|null>(null);
  const field=useRef<HTMLInputElement>(null),submitButton=useRef<HTMLButtonElement>(null);
  const intent=useRef<MaximumIntent|null>(null),generation=useRef(0),cancellation=useRef<AbortController|null>(null);
  const review=useRef<{key:string;quote:MaximumQuote;acknowledged:boolean}|null>(null);
  const allowed=Boolean(session.state==='authenticated'&&session.signedIn&&session.subjectId&&session.fingerprint&&!session.organizationId&&session.roles.includes('buyer'));
  useEffect(()=>()=>{generation.current++;cancellation.current?.abort();intent.current=null;review.current=null;},[]);
  useEffect(()=>{if(focusOn)(focusOn.control==='field'?field:submitButton).current?.focus();},[focusOn]);
  const sending=state==='sending',unsettled=sending||state==='uncertain';
  const paused=Boolean(held)&&!unsettled;
  useEffect(()=>{onSendingChange?.(sending);},[sending,onSendingChange]);
  useEffect(()=>{
    if(!bidAgainFor) return;
    const fill=(event:Event)=>{
      const {listingId,minimum}=(event as CustomEvent<BidAgain>).detail;
      // A disabled field holds the exact amount of a submission still being confirmed.
      if(listingId!==bidAgainFor||!field.current||field.current.disabled) return;
      setValue(amountText(minimum));setQuote(null);setState('idle');setFocusOn({control:'field'});
    };
    window.addEventListener(BID_AGAIN,fill);
    return ()=>window.removeEventListener(BID_AGAIN,fill);
  },[bidAgainFor]);
  /** Shows an answer and puts focus back where the buyer acts on it. */
  function answer(next:FormState) {setState(next);setFocusOn({control:next==='quoted'||next==='uncertain'?'submit':'field'});}
  /** The service answered: the submission is over. */
  function settle(next:FormState) {intent.current=null;review.current=null;setQuote(null);onUnconfirmed?.(null);answer(next);}
  /** No answer: the exact request and key stay, here and with the surrounding page. */
  function unanswered(submission:MaximumIntent,acknowledgement:Unconfirmed['review']) {
    onUnconfirmed?.({auctionId,intent:submission,review:acknowledgement,value});answer('uncertain');
  }
  async function submit() {
    if(!allowed||state==='sending'||state==='quoting'||!session.fingerprint||!getQuote) return;
    // A reopened dialog carries on with the submission it was closed on.
    if(kept) {intent.current??=kept.intent;review.current??=kept.review;}
    if(held&&!intent.current) return;
    if(navigator.onLine===false) {answer(intent.current?'uncertain':'offline');return;}
    const amount=parseMaximum(value);
    if(amount===null) {answer('invalidAmount');return;}
    const epoch=generation.current;
    cancellation.current??=new AbortController();
    const signal=cancellation.current.signal;
    if(!quote&&!intent.current) {
      setState('quoting');
      try {
        const preview=await getQuote(amount,signal);
        if(epoch!==generation.current) return;
        if(preview.amount_minor!==amount||preview.auction_revision!==revision||!Number.isSafeInteger(preview.buyer_fee_minor)||preview.buyer_fee_minor<0||
          !Number.isSafeInteger(preview.total_minor)||preview.total_minor<amount||preview.currency!==currency||
          !preview.fee_quote_id||!(msUntil(preview.expires_at)>0)) throw new Error('invalid_quote');
        setQuote(preview);answer('quoted');
      } catch(error) {
        if(epoch===generation.current) answer(error instanceof ApiError&&[401,403].includes(error.status)?'denied':error instanceof ApiError&&error.status===422?'invalidAmount':'quoteUnavailable');
      }
      return;
    }
    // An uncertain operation always retries the exact original body/key, even
    // after quote expiry. Only the authoritative runtime can reconcile it.
    if(!intent.current&&quote&&msUntil(quote.expires_at)<=0) {setQuote(null);answer('quoteExpired');return;}
    intent.current??={key:crypto.randomUUID(),amount_minor:amount,fee_quote_id:quote!.fee_quote_id,revision,owner:session.fingerprint,after:sequence};
    const pending=intent.current;
    review.current??={key:crypto.randomUUID(),quote:quote!,acknowledged:false};
    const acknowledgement=review.current;
    setState('sending');
    try {
      if(!acknowledgement.acknowledged) {
        await reviewMaximum(acknowledgement.quote,acknowledgement.key,signal);
        acknowledgement.acknowledged=true;
      }
      const result=await sendMaximum(auctionId,pending,signal);
      if(epoch!==generation.current||pending.owner!==session.fingerprint) return;
      if(result.status==='succeeded') {
        labSignal('bid-placed');
        settle('acknowledged');setValue('');onRefresh();
        const receipts=pending.after!==undefined&&result.accepted_sequence!==undefined?{after:pending.after,through:result.accepted_sequence}:undefined;
        onSaved?.(pending.amount_minor,result.current_minor,receipts);
      } else if(result.status==='denied') {settle(amountRefusal(result.code)??'denied');onRefresh();}
      else unanswered(pending,acknowledgement);
    } catch(error) {
      if(epoch!==generation.current) return;
      const next=sendFailure(error);
      if(next==='uncertain') {unanswered(pending,acknowledgement);return;}
      // A conflict about the amount itself says that reason beside the field.
      const reason=next==='stale'&&error instanceof ApiError?amountRefusal(error.code):undefined;
      settle(reason??next);
      if(reason) onRefresh();
    }
  }
  const frozen=unsettled||state==='quoting';
  const open=session.state==='authenticated'&&allowed&&Boolean(getQuote);
  // A refusal about the amount is said beside the field; every other answer below it.
  const refused=state==='invalidAmount'||amountRefusal(state)!==undefined;
  const body=session.state==='restoring'?<Waiting label={t.loading}/>:session.state==='unavailable'?<State headingLevel={3} title={t.unavailable} kind="error"><Button raised onClick={()=>void refreshSession().catch(()=>{})}>{t.retry}</Button></State>:!allowed?<State headingLevel={3} title={session.signedIn?t.accessDenied:t.signIn} kind="locked">{!session.signedIn&&<ButtonLink raised href={signInHref(signInNext??'/buyer',locale)}>{t.account}</ButtonLink>}</State>:!getQuote?<State headingLevel={3} title={t.unavailable} kind="error"/>:<form onSubmit={event=>{event.preventDefault();void submit();}}>
    <Input ref={field} id={`maximum-${auctionId}`} label={`${t.maximumLabel} (${verbatim(currency)})`} hint={t.howItWorks} error={refused?t[state as 'invalidAmount']:undefined}
      inputMode="decimal" dir="ltr" autoComplete="off" value={value} disabled={frozen} onValueChange={next=>{setValue(next);setQuote(null);setState('idle');}}/>
    {quote&&<div className="proxy-quote"><p>{t.sampleFeePolicy}</p><p>{t.quoteBasis}</p><dl>
      <div><dt>{t.quoteFee}</dt><dd><Figure>{bidMoney(quote.buyer_fee_minor,locale,quote.currency)}</Figure></dd></div>
      <div><dt>{t.quoteTotal}</dt><dd><Figure>{bidMoney(quote.total_minor,locale,quote.currency)}</Figure></dd></div>
    </dl></div>}
    <p role="status" aria-live="polite">{state==='quoted'&&savedQuote&&!quote?t.stale:state==='idle'||refused?'':state==='sending'?t.sending:t[state]}</p>
    {paused&&<p role="status">{bidCopy.saleHeld}</p>}
    <div className="proxy-actions"><Button ref={submitButton} raised type="submit" disabled={paused||sending||state==='quoting'}>{state==='uncertain'?t.retry:state==='sending'?t.sending:quote?t.setMaximum:t.previewMaximum}</Button>
      {state==='stale'&&<Button variant="outline" raised onClick={onRefresh}>{t.refreshAuction}</Button>}</div>
  </form>;
  // The form says how a maximum works under its field; the other states say it first.
  const how=open?null:<p>{t.howItWorks}</p>;
  if(bare) return <div className="proxy-panel">{how}{body}</div>;
  return <Card className="proxy-panel"><CardHead title={t.privateMaximum} icon={Gavel}/>{how}{body}{footer}</Card>;
}

/** Names the watch at the top of the buyer's own auction page. */
function AuctionHead({listingId,locale,maximum}:{listingId:string;locale:'en'|'ar';maximum:string|null}) {
  const t=locale==='ar'?ar:en,discovery=locale==='ar'?discoveryAr:discoveryEn;
  const watch=usePageRead(watchRead(listingId));
  return <Card className="buyer-activity">
    {watch.data?<><PublicPhoto photo={watch.data.photos[0]??null} fallback={discovery.noPhoto} eager/>
      <div><h2>{watch.data.title}</h2><p className="buyer-note">{watch.data.brand} · <Verbatim>{watch.data.model}</Verbatim></p></div></>
      :watch.isError?<State title={t.watchUnavailable} kind="error"><Button raised onClick={()=>void watch.refetch()}>{t.retry}</Button></State>
      :<Waiting label={t.watchLoading}/>}
    {maximum&&<p><strong>{maximum}</strong></p>}
    <div className="proxy-actions"><ButtonLink raised variant="outline" href={`/${locale}/watches/${listingId}`}>{t.viewWatch}</ButtonLink></div>
  </Card>;
}

type SavedMaximum={auctionId:string;amount_minor:number;currency:'USD'|'LBP';price_minor:number};
const savedKey=(buyer:string|null,listingId?:string)=>['L06','own-maximum',buyer,listingId] as const;

/** L04 supplies the listing id; Auction owns its canonical lot and revision. */
export default function ProxyBidSlot({locale,resourceId}:SlotContext) {
  const t=locale==='ar'?ar:en,cache=useQueryClient(),session=useBuyerSession();
  // The same slot also makes up the buyer's own auction page, which names the watch and carries the history.
  const ownPage=Boolean(usePathname()?.includes('/buyer/auctions/'));
  const buyer=session.state==='authenticated'&&session.signedIn&&!session.organizationId&&session.roles.includes('buyer')?session.subjectId:null;
  // The maximum the auction accepted during this visit, held in memory only: no read returns a buyer's own maximum yet.
  const memory=useQuery<SavedMaximum|null>({queryKey:savedKey(buyer,resourceId),queryFn:()=>null,enabled:false,staleTime:Infinity,gcTime:Infinity});
  // SlotContext.resourceId is the listing id, as on the published manual bid slot.
  // Share its query, read and poll rule so two bid controls do not double the poll budget
  // and a watch with no running auction is not read every second.
  const query=useQuery(listingAuctionQuery(resourceId));
  const validPage=Array.isArray(query.data?.items)&&query.data.items.length<=100;
  const auction=validPage?query.data!.items[0]:undefined;
  const canonical=auction&&typeof auction.id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(auction.id)&&
    auction.listing_id===resourceId&&(auction.currency==='USD'||auction.currency==='LBP')&&Number.isSafeInteger(auction.revision)&&auction.revision>0;
  const saved=buyer&&auction&&memory.data?.auctionId===auction.id?memory.data:null;
  const [changing,setChanging]=useState<{value:string}|null>(null),[sending,setSending]=useState(false);
  // The auction and buyer a maximum was sent for: the form stays so its answer is read, even after the end.
  const [answering,setAnswering]=useState('');
  const asked=`${auction?.id}:${session.fingerprint}`;
  const onSending=useCallback((value:boolean)=>{setSending(value);if(value) setAnswering(asked);},[asked]);
  // A change the service has not confirmed outlives its dialog, for the same buyer and auction only.
  const [unconfirmed,setUnconfirmed]=useState<Unconfirmed|null>(null);
  const unconfirmedChange=unconfirmed&&unconfirmed.auctionId===auction?.id&&unconfirmed.intent.owner===session.fingerprint?unconfirmed:null;
  const focusSaved=useRef(false);
  // With a saved maximum on the buyer's own page, "Bid again" opens the change dialog at the next minimum.
  const reopens=ownPage&&Boolean(saved)&&auction?.status==='live';
  useEffect(()=>{
    if(!reopens) return;
    const open=(event:Event)=>{const {listingId,minimum}=(event as CustomEvent<BidAgain>).detail;if(listingId===resourceId) setChanging({value:amountText(minimum)});};
    window.addEventListener(BID_AGAIN,open);
    return ()=>window.removeEventListener(BID_AGAIN,open);
  },[reopens,resourceId]);
  if(!resourceId||(!ownPage&&!auction&&query.isSuccess&&validPage)) return null;
  const pageLink=!ownPage&&buyer&&canonical?<ButtonLink raised variant="outline" href={`/${locale}/buyer/auctions/${resourceId}`}>{t.openAuctionPage}</ButtonLink>:null;
  let maximum:ReactNode=null;
  // A maximum sent or still waiting for its answer keeps the form, even once the auction has ended.
  if(canonical&&(auction.status==='live'||answering===asked||unconfirmedChange)) {
    const refresh=()=>{void query.refetch();void cache.invalidateQueries({queryKey:['L06','buyer-workspace']});};
    const form=(inDialog:boolean)=><MaximumForm auctionId={auction.id} revision={auction.revision} currency={auction.currency} locale={locale}
      signInNext={`/buyer/auctions/${resourceId}`} getQuote={(amount,signal)=>previewMaximum(auction,amount,{subjectId:session.subjectId!,accessFingerprint:session.fingerprint!},signal)}
      sequence={auction.accepted_sequence} held={auction.status!=='live'||!takesBids(auction)}
      onRefresh={refresh} bare={inDialog} initialValue={inDialog?changing?.value:undefined} onSendingChange={onSending}
      unconfirmed={unconfirmedChange} onUnconfirmed={setUnconfirmed}
      bidAgainFor={ownPage&&!inDialog?resourceId:undefined}
      footer={pageLink&&<div className="proxy-actions">{pageLink}</div>}
      onSaved={(amount,price,receipts)=>{
        cache.setQueryData<SavedMaximum>(savedKey(buyer,resourceId),{auctionId:auction.id,amount_minor:amount,currency:auction.currency,price_minor:price??auction.current_minor});
        // The history can then mark the row this maximum wrote.
        if(buyer&&receipts) rememberSentBid(cache,buyer,auction.id,receipts);
        if(inDialog) {setChanging(null);setSending(false);} else focusSaved.current=true;
      }}/>;
    const noteId=`proxy-saved-${auction.id}`;
    maximum=!saved?form(false):<><Card className="proxy-panel"><CardHead title={t.privateMaximum} icon={Gavel}/><p>{t.howItWorks}</p>
      <div tabIndex={-1} aria-describedby={noteId} ref={node=>{if(node&&focusSaved.current){focusSaved.current=false;node.focus();}}}><strong>{t.yourMaximum.replace('{amount}',bidMoney(saved.amount_minor,locale,saved.currency))}</strong></div>
      <p id={noteId} role="status">{unconfirmedChange?t.uncertain:saved.price_minor>saved.amount_minor?t.passed:auction.current_minor>saved.amount_minor?t.priceAbove:t.acknowledged}</p>
      <div className="proxy-actions">{auction.status==='live'&&<Button raised variant="outline" onClick={()=>setChanging({value:''})}>{t.change}</Button>}{pageLink}</div>
    </Card>
    <Dialog open={Boolean(changing)} onOpenChange={open=>{if(!open&&!sending) setChanging(null);}}>
      <DialogContent title={t.changeTitle} closeLabel={t.close} size="form" onOpenAutoFocus={event=>{
        // The buyer opened this to type an amount, so typing starts at once.
        const amount=(event.target as HTMLElement).querySelector('input');
        if(amount&&!amount.disabled){event.preventDefault();amount.focus();}
      }}>{form(true)}</DialogContent>
    </Dialog></>;
  } else if(query.isPending||auction||!query.isSuccess||!validPage) {
    // A read that cannot be asked for until the connection returns says so once, with nothing marked busy.
    const waiting=query.isPending&&query.fetchStatus==='paused';
    const message=waiting?t.waitingConnection:query.isPending?t.loading:canonical&&auction.status==='scheduled'?t.auctionScheduled:canonical&&auction.status==='ended'?t.auctionEnded:t.unavailable;
    maximum=<Card className="proxy-panel"><CardHead title={t.privateMaximum} icon={Gavel}/><p>{t.privacy}</p>{waiting?<State headingLevel={3} title={message} icon={WifiOff}/>:query.isPending?<Waiting label={message}/>:<State headingLevel={3} title={message} kind={query.isError?'error':'empty'} icon={Gavel}>{query.isError&&<Button raised onClick={()=>void query.refetch()}>{t.retry}</Button>}</State>}{pageLink&&<div className="proxy-actions">{pageLink}</div>}</Card>;
  }
  if(!ownPage) return maximum;
  const headMaximum=!buyer?null:saved?t.headMaximum.replace('{amount}',bidMoney(saved.amount_minor,locale,saved.currency)):t.headMaximumUnknown;
  return <><AuctionHead listingId={resourceId} locale={locale} maximum={headMaximum}/><LiveAuction key={resourceId} listingId={resourceId}/>{maximum}</>;
}
