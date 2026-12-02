'use client';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, Select, State, StatusBadge, formatDate } from '@beirut-time/ui/foundation';
import { authenticatedRequest } from '@/features/identity/session';
import { ApiError } from '@/lib/api/client';
import { useLocale } from '@/shell/locale-context';
import { useAccessContext } from '@/shell/access-context';

const root='/api/web/v1/orders/v1/customization-watches';
type OwnedWatch={order_id:string;watch_id:string;listing_id:string|null;released_at:string};
type OwnedTitle={id:string;brand:string|null;model:string|null;reference:string|null};
type Link={operation_id:string;order_id:string;watch_id:string;state:'pending'|'linked'|'refused';reason:string|null};
type Choices={request_id:string;watch_context:string|null;request_revision:number;binding_revision:number;watch_id:string|null;link:Link|null;watches:OwnedWatch[]};

const words={
 en:{title:'Link your watch',body:'Tell the brand which of your watches to customize. Only watches you bought here and whose purchase is complete can be linked.',choose:'Your watch',link:'Link this watch',relink:'Link this watch instead',retry:'Try the same link again',linked:'Linked',linkedBody:'The brand will work on this watch:',saving:'Saving your link',pending:'We could not confirm the link yet. Try the same link again; it will never be linked twice.',none:'No watch to link yet',noneBody:'A watch you bought here appears once its purchase is complete. Watches still being paid for or delivered cannot be linked.',loading:'Loading your watches',unavailable:'Your watches could not be loaded. Try again.',reload:'Reload',bought:'Bought',watch:'Watch',error:'This watch could not be linked. Reload and try again.',watch_not_owned:'Only a watch whose purchase you completed can be linked.',stale_revision:'This request changed. Reload it and choose the watch again.',decision_pending:'The brand is deciding on this request, so the watch cannot change now.',link_pending:'An earlier link is still being saved. Try again in a moment.',watch_not_needed:'This request is not about a watch you own.',select:{placeholder:'Choose a watch',filter:'Find a watch',emptyTitle:'No watches',emptyBody:'No watch matches.',close:'Close',loading:'Loading',errorTitle:'Not available',errorBody:'The list did not load.',retry:'Try again'}},
 ar:{title:'اربط ساعتك',body:'أخبر العلامة أي ساعة من ساعاتك تريد تخصيصها. يمكن ربط الساعات التي اشتريتها هنا واكتملت عملية شرائها فقط.',choose:'ساعتك',link:'اربط هذه الساعة',relink:'اربط هذه الساعة بدلاً منها',retry:'أعد محاولة الربط نفسه',linked:'تم الربط',linkedBody:'ستعمل العلامة على هذه الساعة:',saving:'جارٍ حفظ الربط',pending:'تعذّر تأكيد الربط بعد. أعد محاولة الربط نفسه؛ لن تُربط الساعة مرتين.',none:'لا ساعة للربط بعد',noneBody:'تظهر الساعة التي اشتريتها هنا بعد اكتمال الشراء. لا يمكن ربط ساعة ما زال دفعها أو تسليمها جارياً.',loading:'جارٍ تحميل ساعاتك',unavailable:'تعذّر تحميل ساعاتك. أعد المحاولة.',reload:'تحديث',bought:'اشتريتها في',watch:'ساعة',error:'تعذّر ربط هذه الساعة. حدّث الصفحة وأعد المحاولة.',watch_not_owned:'يمكن ربط ساعة أكملت شراءها فقط.',stale_revision:'تغيّر هذا الطلب. حدّثه واختر الساعة من جديد.',decision_pending:'العلامة تقرر بشأن هذا الطلب، لذلك لا يمكن تغيير الساعة الآن.',link_pending:'ما زال ربط سابق قيد الحفظ. أعد المحاولة بعد قليل.',watch_not_needed:'هذا الطلب لا يخص ساعة تملكها.',select:{placeholder:'اختر ساعة',filter:'ابحث عن ساعة',emptyTitle:'لا ساعات',emptyBody:'لا ساعة تطابق البحث.',close:'إغلاق',loading:'جارٍ التحميل',errorTitle:'غير متاح',errorBody:'لم تُحمّل القائمة.',retry:'أعد المحاولة'}},
};
const refusals=['watch_not_owned','stale_revision','decision_pending','link_pending','watch_not_needed'] as const;

// A 403 here can mean "not your watch", so only an ended sign-in leaves the page.
const signedOut=(error:unknown)=>error instanceof ApiError&&error.status===401;

/** The buyer picks one completed purchase as the watch of a submitted request; a retry resends the same link. */
export default function LinkWatch({requestId,onDenied}:{requestId:string;onDenied:()=>void}){
 const locale=useLocale(),t=words[locale==='ar'?'ar':'en'],access=useAccessContext(),fingerprint=access.fingerprint;
 const[chosen,setChosen]=useState<string|null>(null),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[error,setError]=useState<unknown>(null);
 const[operation,setOperation]=useState<{key:string;body:{order_id:string;request_revision:number;expected_binding_revision:number}}|null>(null);
 const choices=useQuery({queryKey:['customization-watch-link',fingerprint,requestId],enabled:!!fingerprint,retry:false,
  queryFn:({signal})=>authenticatedRequest<Choices>(`${root}/${encodeURIComponent(requestId)}`,{signal,accessFingerprint:fingerprint??undefined})});
 const watches=choices.data?.watches??[];
 const listings=watches.flatMap(item=>item.listing_id?[item.listing_id]:[]);
 // One batched read names every watch from Catalog's own record of the listing, which outlives the sale.
 const names=useQuery({queryKey:['customization-watch-titles',fingerprint,listings.join(',')],enabled:!!fingerprint&&listings.length>0,retry:false,staleTime:300_000,
  queryFn:({signal})=>authenticatedRequest<{items:OwnedTitle[]}>(`/api/web/v1/catalog/v1/buyer/owned-watch-titles?ids=${listings.join(',')}`,{signal,accessFingerprint:fingerprint??undefined})});
 const titles=new Map((names.data?.items??[]).map(entry=>[entry.id,[entry.brand,entry.model].filter(Boolean).join(' ')]));
 const label=(item:OwnedWatch)=>`${(item.listing_id&&titles.get(item.listing_id))||t.watch} · ${t.bought} ${formatDate(item.released_at,locale)}`;
 const ended=signedOut(choices.error);
 useEffect(()=>{if(ended)onDenied();},[ended,onDenied]);
 async function link(){
  let op=operation;
  if(!op){
   const current=choices.data,order=watches.find(item=>item.order_id===chosen);
   if(!current||!order)return;
   op={key:crypto.randomUUID(),body:{order_id:order.order_id,request_revision:current.request_revision,expected_binding_revision:current.binding_revision}};
   setOperation(op);
  }
  setBusy(true);setError(null);setUncertain(true);
  try{
   await authenticatedRequest<Link>(`${root}/${encodeURIComponent(requestId)}`,{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':op.key},body:JSON.stringify(op.body),accessFingerprint:fingerprint??undefined});
   setOperation(null);setUncertain(false);setChosen(null);
  }catch(e){
   if(signedOut(e)){onDenied();return;}
   setError(e);
   if(e instanceof ApiError&&e.status<500){setOperation(null);setUncertain(false);}
  }finally{setBusy(false);void choices.refetch();}
 }
 if(ended||(choices.data&&choices.data.watch_context!=='owned_watch'))return null;
 if(choices.isPending)return <State kind="loading" title={t.title} body={t.loading}/>;
 if(!choices.data)return <State kind="error" title={t.title} body={t.unavailable}><Button raised variant="outline" onClick={()=>void choices.refetch()}>{t.reload}</Button></State>;
 const data=choices.data,linkedIndex=watches.findIndex(item=>item.watch_id===data.watch_id);
 const waiting=data.link?.state==='pending'&&!operation;
 const code=error instanceof ApiError?refusals.find(name=>name===error.code):undefined;
 return <section aria-label={t.title} className="request-form"><h3 className="bt-heading">{t.title}</h3><p className="bt-text">{t.body}</p>
  {data.watch_id&&<p className="bt-text" role="status"><StatusBadge tone="success">{t.linked}</StatusBadge> {t.linkedBody} <bdi>{linkedIndex>=0?label(watches[linkedIndex]):t.watch}</bdi></p>}
  {(waiting||uncertain)&&<p className="bt-text" role="status"><StatusBadge tone="warning">{t.saving}</StatusBadge> {uncertain?t.pending:''}</p>}
  {watches.length?<>
   <Select label={t.choose} messages={t.select} value={chosen} disabled={busy||uncertain} options={watches.map(item=>({value:item.order_id,label:label(item),disabled:item.watch_id===data.watch_id}))} onValueChange={setChosen}/>
   <div className="request-tools"><Button raised disabled={busy||(!uncertain&&(!chosen||waiting))} onClick={()=>void link()}>{uncertain?t.retry:data.watch_id?t.relink:t.link}</Button><Button raised variant="outline" disabled={busy} onClick={()=>void choices.refetch()}>{t.reload}</Button></div>
  </>:!data.watch_id&&<State title={t.none} body={t.noneBody}><Button raised variant="outline" onClick={()=>void choices.refetch()}>{t.reload}</Button></State>}
  {!!error&&<p className="bt-text" role="alert">{uncertain?t.pending:code?t[code]:t.error}</p>}
 </section>;
}
