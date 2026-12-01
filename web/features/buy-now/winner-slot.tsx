'use client';
import {useQuery} from '@tanstack/react-query';
import {Button,ButtonLink,Card,CardHead,Facts,State, Verbatim} from '@beirut-time/ui/foundation';
import {request} from '@/lib/api/client';
import {bidMoney} from '@/features/auction-management/api';
import {authenticatedRequest,useSession} from '@/features/identity/session';
import type {SlotContext} from '@/registry-types';
import {auctionResultKey,readAuctionResult} from '@/features/live-bids/outcome';

type Result={status:string;reason?:string|null;winner?:string|null;closing_minor?:number|null;currency?:string|null};

const copy={
  en:{title:'Auction result',checking:'Checking the result…',failed:'Result unavailable',stale:'This result could not be refreshed',retry:'Reload',
    legacy:'The auction ended at its scheduled time. An earlier purchase of this watch is under review, and any payment hold stays in place.',
    noBids:'No sale. No bids were placed, so there is no winner and no order.',
    reserve:'No sale. The highest bid did not reach the reserve price, so there is no winner and no order.',
    noSale:'No sale. This auction has no winner and no order.',
    pending:'Bidding is decided. The order for the winner is still being set up.',closed:'Auction closed',
    denied:'Bidding ended, and the result is under review before an order can be made.',open:'Auction not closed yet',
    winner:'Winner',winning:'Winning bid',highest:'Highest bid',
    mineFailed:'We could not check whether you won',won:'You won this auction.',pay:'Continue to simulated payment'},
  ar:{title:'نتيجة المزاد',checking:'جارٍ التحقق من النتيجة…',failed:'النتيجة غير متاحة',stale:'تعذّر تحديث هذه النتيجة',retry:'أعد التحميل',
    legacy:'انتهى المزاد في موعده المحدد. هناك شراء سابق لهذه الساعة قيد المراجعة، وأي مبلغ محجوز يبقى محجوزًا.',
    noBids:'لم يتم البيع. لم تُقدَّم أي مزايدة، فلا فائز ولا طلب.',
    reserve:'لم يتم البيع. أعلى مزايدة لم تبلغ السعر الاحتياطي، فلا فائز ولا طلب.',
    noSale:'لم يتم البيع. لا فائز ولا طلب في هذا المزاد.',
    pending:'حُسمت المزايدة. لا يزال طلب الفائز قيد الإعداد.',closed:'أُغلق المزاد',
    denied:'انتهت المزايدة، والنتيجة قيد المراجعة قبل إنشاء الطلب.',open:'لم يُغلق المزاد بعد',
    winner:'الفائز',winning:'المزايدة الفائزة',highest:'أعلى مزايدة',
    mineFailed:'تعذّر التحقق مما إذا كنت الفائز',won:'فزت بهذا المزاد.',pay:'تابع إلى الدفع التجريبي'},
} as const;

function sentence(result:Result|undefined,t:typeof copy['en'|'ar']){
  switch(result?.status){
    case 'ended_legacy_review':return t.legacy;
    case 'no_sale':return result.reason==='no_bids'?t.noBids:result.reason==='reserve_not_met'?t.reserve:t.noSale;
    case 'allocation_pending':return t.pending;
    case 'closed':return t.closed;
    case 'allocation_denied':return t.denied;
    default:return t.open;
  }
}

// Who won and at what price, once that is settled. A reserve that was not reached names the highest bid and nobody
// as winner; a result under review names neither.
function facts(result:Result|undefined,locale:'en'|'ar',t:typeof copy['en'|'ar']){
  if(!result)return [];
  const price=typeof result.closing_minor==='number'&&result.currency?bidMoney(result.closing_minor,locale,result.currency):null;
  if(result.status==='closed'||result.status==='allocation_pending')return [
    ...(result.winner?[{key:'winner',label:t.winner,value:<Verbatim>{result.winner}</Verbatim>}]:[]),
    ...(price?[{key:'price',label:t.winning,value:price}]:[]),
  ];
  return result.status==='no_sale'&&result.reason==='reserve_not_met'&&price?[{key:'price',label:t.highest,value:price}]:[];
}

// An auction that ended or was cancelled never runs again, so its lot is not asked for again.
const over=(status:string|undefined)=>status==='ended'||status==='cancelled';
// The result is asked again only while it moves on its own: before the close is recorded and while the winner's
// order is being made. A sale, a no-sale or a result waiting on a person's review stays as shown until the page opens again.
const settling=(status:string|undefined)=>status===undefined||status==='not_closed'||status==='allocation_pending';

export default function WinnerSlot({resourceId,locale}:SlotContext){
  const session=useSession(),t=copy[locale];
  const auction=useQuery({queryKey:['l13-close-lot',resourceId],queryFn:({signal})=>request<{items:{id:string;status?:'scheduled'|'live'|'ended'|'cancelled'}[]}>('/api/web/v1/auction/v1/auctions?listing_id='+encodeURIComponent(resourceId!),{signal}),enabled:!!resourceId,retry:false,refetchInterval:query=>over(query.state.data?.items[0]?.status)?false:10000});
  const lot=auction.data?.items[0],id=lot?.id,running=lot?.status==='live'||lot?.status==='scheduled';
  const result=useQuery({queryKey:auctionResultKey(id??''),queryFn:({signal}):Promise<Result>=>readAuctionResult(id!,signal),enabled:!!id&&!running,retry:false,refetchInterval:query=>settling(query.state.data?.status)?10000:false});
  const mine=useQuery({queryKey:['l13-own-close',session?.access_fingerprint,id,result.data?.status],queryFn:({signal})=>authenticatedRequest<{won:boolean;order_id:string|null}>('/api/web/v1/auction/v1/auctions/'+id+'/my-fixed-end-result',{signal,accessFingerprint:session!.access_fingerprint}),enabled:!!id&&!running&&!!session&&session.principal.roles.includes('buyer')&&!session.principal.actor.organization_id,retry:false});
  // The block appears once the auction has closed. An ended auction with no result yet shows nothing; a result
  // that cannot be read says so, with a way to try again. A settled result stays when a later refresh fails.
  const closed=!!result.data&&result.data.status!=='not_closed';
  if(!id||running||!closed&&!result.error)return null;
  const rows=facts(result.data,locale,t),failure=!!result.error||!!auction.error;
  // A buyer is told they won only while the result names a winner: never while it is under review.
  const decided=result.data?.status==='closed'||result.data?.status==='allocation_pending';
  const again=<Button raised onClick={()=>{void auction.refetch();if(id)void result.refetch();}}>{t.retry}</Button>;
  return <Card as="section" className="checkout-slot auction-result"><CardHead title={t.title}/>
    {result.isFetching&&!result.data?<State kind="loading" headingLevel={3} title={t.checking}/>
    :!closed?<State kind="error" headingLevel={3} title={t.failed}>{again}</State>
    :<><p className="auction-result-line">{sentence(result.data,t)}</p>{rows.length>0&&<Facts items={rows}/>}
      {failure&&<State kind="error" headingLevel={3} title={t.stale}>{again}</State>}</>}
    {decided&&mine.error&&!mine.data&&<State kind="error" headingLevel={3} title={t.mineFailed}><Button raised onClick={()=>void mine.refetch()}>{t.retry}</Button></State>}
    {decided&&mine.data?.won&&<p className="auction-result-line">{t.won}</p>}
    {decided&&mine.data?.won&&mine.data.order_id&&<ButtonLink raised href={`/${locale}/checkout/${mine.data.order_id}`}>{t.pay}</ButtonLink>}
  </Card>;
}
