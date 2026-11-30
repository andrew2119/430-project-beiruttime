'use client';

import {useRef,useState,type FormEvent,type ReactNode} from 'react';
import {useQuery} from '@tanstack/react-query';
import {Button,Card,CardHead,Checkbox,LoadingRows,Textarea} from '@beirut-time/ui';
import {authenticatedRequest} from '@/features/identity/session';
import {ApiError} from '@/lib/api/client';
import {useLocale} from '@/shell/locale-context';

const endpoint='/api/web/v1/orders/v1/sale-delivery-terms';
const copy={
  en:{title:'Delivery terms',address:'Delivery address in Lebanon',accept:'I accept delivery to this address and will receive the watch myself.',
    window:'Review window after receiving the watch (hours)',save:'Accept delivery terms',saving:'Saving delivery terms…',accepted:'Delivery terms accepted.',
    unavailable:'We could not verify the delivery terms. Payment is not available here yet.',retry:'Check delivery terms',repeat:'Retry the same acceptance',
    stale:'Delivery terms changed. Check the current terms before trying again.'},
  ar:{title:'شروط التسليم',address:'عنوان التسليم في لبنان',accept:'أوافق على التسليم إلى هذا العنوان وسأتسلّم الساعة بنفسي.',
    window:'مهلة المراجعة بعد استلام الساعة (بالساعات)',save:'قبول شروط التسليم',saving:'جارٍ حفظ شروط التسليم…',accepted:'تم قبول شروط التسليم.',
    unavailable:'تعذّر التحقق من شروط التسليم. الدفع غير متاح هنا بعد.',retry:'التحقق من شروط التسليم',repeat:'إعادة محاولة القبول نفسه',
    stale:'تغيّرت شروط التسليم. تحقّق من الشروط الحالية قبل إعادة المحاولة.'},
};

type Binding={order_id:string;watch_id:string;listing_id:string;listing_revision:number;quote_id:string;quote_revision:number;
  policy_revision:number;authorized_recipient:string;accepted_window_hours:number};
type Current={order_id:string;state:'required';terms:Binding}|{order_id:string;state:'accepted';terms:Binding&{address:string;operation_id:string};source_revision:number}|
  {order_id:string;state:'unavailable'|'not_required';terms:null};

export default function DeliveryTerms({orderId,fingerprint,children}:{orderId:string;fingerprint:string;children:ReactNode}){
  const locale=useLocale(), t=copy[locale];
  const current=useQuery({queryKey:['checkout-delivery-terms',fingerprint,orderId],
    queryFn:({signal})=>authenticatedRequest<Current>(`${endpoint}/${encodeURIComponent(orderId)}`,{signal,accessFingerprint:fingerprint,cache:'no-store'}),retry:false});
  const [address,setAddress]=useState(''),[agreed,setAgreed]=useState(false),[busy,setBusy]=useState(false),
    [error,setError]=useState<'stale'|'unavailable'|null>(null),[pending,setPending]=useState(false);
  const original=useRef<{key:string;body:string}|null>(null), active=useRef(false);
  const data=current.data?.order_id===orderId&&!current.error?current.data:null;
  const terms=data?.state==='required'&&data.terms.order_id===orderId?data.terms:null;
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(active.current||(!original.current&&(!terms||!agreed||address.trim().length<3)))return;
    active.current=true;setBusy(true);setError(null);
    const key=original.current?.key??crypto.randomUUID();
    const intent=original.current??{key,body:JSON.stringify({...terms,operation_id:key,address:address.trim()})};
    original.current=intent;setPending(true);
    try{
      const receipt=await authenticatedRequest<{operation_id:string;order_id:string;state:string}>(endpoint,{method:'POST',cache:'no-store',
        accessFingerprint:fingerprint,headers:{'Content-Type':'application/json','Idempotency-Key':intent.key},body:intent.body});
      if(receipt.operation_id!==intent.key||receipt.order_id!==orderId||receipt.state!=='accepted')throw new Error('delivery_unconfirmed');
      await current.refetch();
    }catch(reason){
      if(reason instanceof ApiError&&[403,409,422].includes(reason.status)){
        original.current=null;setPending(false);setAgreed(false);setError('stale');void current.refetch();
      }else{setError('unavailable');}
    }finally{active.current=false;setBusy(false);}
  }
  if(data?.state==='not_required')return <>{children}</>;
  if(data?.state==='accepted'&&data.terms.order_id===orderId)return <><Card><CardHead title={t.title}/><p role="status">{t.accepted}</p>
    <p dir="auto">{data.terms.address}</p><p>{t.window}: {data.terms.accepted_window_hours.toLocaleString(locale)}</p></Card>{children}</>;
  return <Card><CardHead title={t.title}/>{current.isPending?<LoadingRows label={t.saving}/>:terms||pending?
    <form className="checkout-form" autoComplete="off" onSubmit={submit}>
      <label>{t.address}<Textarea value={address} onChange={event=>setAddress(event.target.value)} disabled={busy||pending} required minLength={3} maxLength={1000}/></label>
      {terms&&<p>{t.window}: {terms.accepted_window_hours.toLocaleString(locale)}</p>}
      <Checkbox checked={agreed} onChange={event=>setAgreed(event.target.checked)} disabled={busy||pending}>{t.accept}</Checkbox>
      <Button disabled={busy||(!pending&&(!agreed||address.trim().length<3))}>{busy?t.saving:pending?t.repeat:t.save}</Button>
      {error&&<p role="alert">{t[error]}</p>}
    </form>:<><p role="status">{t.unavailable}</p><Button type="button" onClick={()=>void current.refetch()}>{t.retry}</Button></>}</Card>;
}
