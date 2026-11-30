'use client';
import {useQuery} from '@tanstack/react-query';
import {Button,ButtonLink,Card,LoadingRows,SectionState} from '@beirut-time/ui';
import {request} from '@/lib/api/client';
import {authenticatedRequest,useSession} from '@/features/identity/session';
import type {SlotContext} from '@/registry-types';

export default function WinnerSlot({resourceId,locale}:SlotContext){
  const session=useSession(),ar=locale==='ar';
  const auction=useQuery({queryKey:['l13-close-lot',resourceId],queryFn:({signal})=>request<{items:{id:string;status?:'scheduled'|'live'|'ended'}[]}>('/api/web/v1/auction/v1/auctions?listing_id='+encodeURIComponent(resourceId!),{signal}),enabled:!!resourceId,retry:false,refetchInterval:10000});
  const lot=auction.data?.items[0],id=lot?.id,running=lot?.status==='live'||lot?.status==='scheduled';
  const result=useQuery({queryKey:['l13-close',id],queryFn:({signal})=>request<{status:string}>('/api/web/v1/auction/v1/auctions/'+id+'/fixed-end-result',{signal}),enabled:!!id&&!running,retry:false,refetchInterval:10000});
  const mine=useQuery({queryKey:['l13-own-close',session?.access_fingerprint,id,result.data?.status],queryFn:({signal})=>authenticatedRequest<{won:boolean;order_id:string|null}>('/api/web/v1/auction/v1/auctions/'+id+'/my-fixed-end-result',{signal,accessFingerprint:session!.access_fingerprint}),enabled:!!id&&!running&&!!session&&session.principal.roles.includes('buyer')&&!session.principal.actor.organization_id,retry:false});
  // The block appears once the auction has closed. An ended auction with no result yet shows nothing; a result
  // that cannot be read says so, with a way to try again.
  const closed=!!result.data&&result.data.status!=='not_closed';
  if(!id||running||!closed&&!result.error)return null;
  return <Card className="checkout-slot"><h3>{ar?'نتيجة المزاد':'Auction result'}</h3>{result.isFetching&&!result.data?<LoadingRows label={ar?'جارٍ التحقق من النتيجة…':'Checking the result…'}/>:result.error||auction.error?<SectionState title={ar?'النتيجة غير متاحة':'Result unavailable'} kind="error"><Button chonk size="sm" onClick={()=>{void auction.refetch();if(id)void result.refetch();}}>{ar?'أعد التحميل':'Reload'}</Button></SectionState>:<p>{result.data?.status==='ended_legacy_review'?(ar?'انتهى المزاد في موعده المحدد. هناك شراء سابق لهذه الساعة قيد المراجعة، وأي مبلغ محجوز يبقى محجوزًا.':'The auction ended at its scheduled time. An earlier purchase of this watch is under review, and any payment hold stays in place.'):result.data?.status==='no_sale'?(ar?'لم يتم البيع. لا فائز ولا طلب في هذا المزاد.':'No sale. This auction has no winner and no order.'):result.data?.status==='allocation_pending'?(ar?'حُسمت المزايدة. لا يزال طلب الفائز قيد الإعداد.':'Bidding is decided. The order for the winner is still being set up.'):result.data?.status==='closed'?(ar?'أُغلق المزاد':'Auction closed'):result.data?.status==='allocation_denied'?(ar?'انتهت المزايدة، والنتيجة قيد المراجعة قبل إنشاء الطلب.':'Bidding ended, and the result is under review before an order can be made.'):(ar?'لم يُغلق المزاد بعد':'Auction not closed yet')}</p>}{mine.error&&<SectionState title={ar?'تعذّر التحقق مما إذا كنت الفائز':'We could not check whether you won'} kind="error"><Button chonk size="sm" onClick={()=>void mine.refetch()}>{ar?'أعد التحميل':'Reload'}</Button></SectionState>}{mine.data?.won&&<p>{ar?'فزت بهذا المزاد.':'You won this auction.'}</p>}{mine.data?.won&&mine.data.order_id&&<ButtonLink chonk size="sm" href={`/${locale}/checkout/${mine.data.order_id}`}>{ar?'تابع إلى الدفع التجريبي':'Continue to simulated payment'}</ButtonLink>}</Card>;
}
