'use client';
import { useEffect, useState } from 'react';
import { Button, Select, StatusBadge } from '@beirut-time/ui/foundation';
import { authenticatedRequest } from '@/features/identity/session';
import { ApiError } from '@/lib/api/client';
import { definePageRead } from '@/lib/page-speed/definition';
import { usePageRead } from '@/lib/page-speed/read';
import { assignmentGate } from './read-gate';
import { useAccessContext } from '@/shell/access-context';
import { useLocale } from '@/shell/locale-context';

const roles=['assessor_id','approver_id','quality_reviewer_id','recovery_operator_id'] as const;
type Role=typeof roles[number];
type Person={subject_id:string;display_name:string};
type Assignment={operation_id:string;state:'pending'|'assigned'|'refused';reason:string|null}&Record<Role,string>;
type Current={request_id:string;buyer_id:string;watch_context:string|null;request_revision:number;binding_revision:number;watch_id:string|null;candidates:Person[];assignment:Assignment|null}&Record<Role,string|null>;
type Body={request_revision:number;expected_binding_revision:number}&Record<Role,string>;

const path=(id:string,organization:string)=>`/api/web/v1/service-operations/v1/customization-assignments/${encodeURIComponent(id)}?organization_id=${encodeURIComponent(organization)}`;
export const assignmentRead=definePageRead({
 key:(fingerprint:string,organization:string,id:string)=>['brand-request-assignment',fingerprint,organization,id],warm:'open-only',fresh:0,
 ask:(signal,fingerprint,organization,id)=>assignmentGate(()=>authenticatedRequest<Current>(path(id,organization),{signal,accessFingerprint:fingerprint}),signal),
});

const words={
 en:{title:'Who handles this request',body:'Choose three different team members to assess, approve and check the quality of the work, and one to step in if something goes wrong. That person may also be one of the three. The buyer is never offered.',assessor_id:'Assesses the request',approver_id:'Approves the work',quality_reviewer_id:'Checks the quality',recovery_operator_id:'Steps in if something goes wrong',save:'Save these people',retry:'Try the same choice again',reload:'Reload',saved:'Saved',saving:'Saving your choice',pending:'We could not confirm the choice yet. Try the same choice again; it will never be saved twice.',distinct:'Choose three different people to assess, approve and check quality.',noWatch:"People can be chosen once the buyer links the watch to this request.",sellerBase:'Choosing people is open only for requests about a watch the buyer already owns.',noStaff:'Your brand needs at least three team members who can handle jobs.',loading:'Loading your team',error:'Your team could not be loaded. Try again.',denied:'Only team members who handle jobs for this brand can choose who handles a request.',refused:'These people could not be saved. Reload and choose again.',people_not_distinct:'Choose three different people to assess, approve and check quality.',buyer_assigned:'The buyer cannot handle their own request.',not_current_staff:'Someone you chose no longer handles jobs for this brand. Reload and choose again.',watch_required:"People can be chosen once the buyer links the watch to this request.",stale_revision:'This request changed. Reload it and choose again.',decision_pending:'A decision on this request is in progress, so its people cannot change now.',watch_binding:"The buyer's watch changed. Reload the request and choose again.",assignment_pending:'An earlier choice is still being saved. Try again in a moment.',select:{placeholder:'Choose a person',filter:'Find a person',emptyTitle:'No one',emptyBody:'No team member matches.',close:'Close',loading:'Loading',errorTitle:'Not available',errorBody:'The list did not load.',retry:'Try again'}},
 ar:{title:'من يتولى هذا الطلب',body:'اختر ثلاثة أعضاء مختلفين من فريقك لتقييم الطلب والموافقة على العمل والتحقق من جودته، وعضواً يتدخل إن حدث خطأ. يمكن أن يكون هذا العضو أحد الثلاثة. لا يظهر المشتري ضمن الخيارات أبداً.',assessor_id:'يقيّم الطلب',approver_id:'يوافق على العمل',quality_reviewer_id:'يتحقق من الجودة',recovery_operator_id:'يتدخل إن حدث خطأ',save:'احفظ هؤلاء الأشخاص',retry:'أعد محاولة الاختيار نفسه',reload:'تحديث',saved:'تم الحفظ',saving:'جارٍ حفظ اختيارك',pending:'تعذّر تأكيد الاختيار بعد. أعد محاولة الاختيار نفسه؛ لن يُحفظ مرتين.',distinct:'اختر ثلاثة أشخاص مختلفين للتقييم والموافقة والتحقق من الجودة.',noWatch:'يمكن اختيار الأشخاص بعد أن يربط المشتري ساعته بهذا الطلب.',sellerBase:'اختيار الأشخاص متاح فقط للطلبات التي تخص ساعة يملكها المشتري.',noStaff:'تحتاج علامتك إلى ثلاثة أعضاء على الأقل يتولون الأعمال.',loading:'جارٍ تحميل فريقك',error:'تعذّر تحميل فريقك. أعد المحاولة.',denied:'يختار من يتولى الطلب أعضاء الفريق الذين يتولون أعمال هذه العلامة فقط.',refused:'تعذّر حفظ هؤلاء الأشخاص. حدّث الصفحة واختر من جديد.',people_not_distinct:'اختر ثلاثة أشخاص مختلفين للتقييم والموافقة والتحقق من الجودة.',buyer_assigned:'لا يمكن للمشتري أن يتولى طلبه.',not_current_staff:'أحد من اخترتهم لم يعد يتولى أعمال هذه العلامة. حدّث الصفحة واختر من جديد.',watch_required:'يمكن اختيار الأشخاص بعد أن يربط المشتري ساعته بهذا الطلب.',stale_revision:'تغيّر هذا الطلب. حدّثه واختر من جديد.',decision_pending:'يجري اتخاذ قرار بشأن هذا الطلب، لذلك لا يمكن تغيير أشخاصه الآن.',watch_binding:'تغيّرت ساعة المشتري. حدّث الطلب واختر من جديد.',assignment_pending:'ما زال اختيار سابق قيد الحفظ. أعد المحاولة بعد قليل.',select:{placeholder:'اختر شخصاً',filter:'ابحث عن شخص',emptyTitle:'لا أحد',emptyBody:'لا عضو يطابق البحث.',close:'إغلاق',loading:'جارٍ التحميل',errorTitle:'غير متاح',errorBody:'لم تُحمّل القائمة.',retry:'أعد المحاولة'}},
};
const READ_TRIES=4;
const refusals=['people_not_distinct','buyer_assigned','not_current_staff','watch_required','stale_revision','decision_pending','watch_binding','assignment_pending'] as const;

/** Brand staff choose the assessor, approver, quality reviewer and recovery operator; a retry resends the same choice. */
export default function Assignments({requestId,organization}:{requestId:string;organization:string}){
 const locale=useLocale(),t=words[locale==='ar'?'ar':'en'],access=useAccessContext(),fingerprint=access.fingerprint;
 const[chosen,setChosen]=useState<Partial<Record<Role,string>>>({}),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[error,setError]=useState<unknown>(null);
 const[operation,setOperation]=useState<{key:string;body:Body}|null>(null);
 const read=usePageRead(fingerprint?assignmentRead(fingerprint,organization,requestId):null);
 const data=read.data&&read.data.request_id===requestId?read.data:null;
 // The service answers "unavailable" for a moment when many requests load at once; the people list is asked
 // for again by itself a few times, so a person reaches the form without pressing Reload.
 const [tries,setTries]=useState(0),refused=read.error instanceof ApiError&&read.error.status<500;
 const {error:readError,refetch}=read;
 useEffect(()=>{
  if(!readError||refused||tries>=READ_TRIES)return;
  const timer=setTimeout(()=>{setTries(count=>count+1);void refetch();},1500*(tries+1));
  return()=>clearTimeout(timer);
 },[readError,refused,tries,refetch]);
 // A read that answered gives back its tries, so a later short outage (after a save) is tried as many times as a first one.
 if(!readError&&!read.isFetching&&tries>0)setTries(0);
 const gaveUp=!!read.error&&(refused||tries>=READ_TRIES);
 const reload=<Button raised variant="outline" disabled={busy} onClick={()=>void read.refetch()}>{t.reload}</Button>;
 if(read.error instanceof ApiError&&read.error.status===403)return <section className="bd-form" aria-label={t.title}><h3 className="bt-heading">{t.title}</h3><p className="bt-text">{t.denied}</p></section>;
 if(!data)return <section className="bd-form" aria-label={t.title}><h3 className="bt-heading">{t.title}</h3><p className="bt-text" role={gaveUp?'alert':'status'}>{gaveUp?t.error:t.loading}</p>{gaveUp&&<div className="bd-actions">{reload}</div>}</section>;
 const people=data.candidates??[],name=(id:string|null)=>people.find(person=>person.subject_id===id)?.display_name??null;
 const picked=Object.fromEntries(roles.map(role=>[role,chosen[role]??data[role]??null])) as Record<Role,string|null>;
 const reviewers=new Set([picked.assessor_id,picked.approver_id,picked.quality_reviewer_id].filter(Boolean));
 const complete=roles.every(role=>!!picked[role])&&reviewers.size===3;
 const waiting=data.assignment?.state==='pending'&&!operation;
 const code=error instanceof ApiError?refusals.find(value=>value===error.code):undefined;
 const closed=!data.watch_id?(data.watch_context==='seller_base'?t.sellerBase:t.noWatch):people.length<3?t.noStaff:null;
 async function save(){
  let op=operation;
  if(!op){
   if(!data||!complete)return;
   op={key:crypto.randomUUID(),body:{request_revision:data.request_revision,expected_binding_revision:data.binding_revision,...picked} as Body};
   setOperation(op);
  }
  setBusy(true);setError(null);
  try{
   await authenticatedRequest<Assignment>(path(requestId,organization),{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':op.key},body:JSON.stringify(op.body),accessFingerprint:fingerprint??undefined});
   setOperation(null);setUncertain(false);setChosen({});
  }catch(e){
   setError(e);
   // Only a send that fails without a clear answer leaves the choice unconfirmed; a refusal is plain.
   if(e instanceof ApiError&&e.status<500){setOperation(null);setUncertain(false);}else setUncertain(true);
  }finally{setBusy(false);void read.refetch();}
 }
 return <section className="bd-form" aria-label={t.title}><h3 className="bt-heading">{t.title}</h3><p className="bt-text">{t.body}</p>
  {data.assignment?.state==='assigned'&&!!data.assessor_id&&<p className="bt-text" role="status"><StatusBadge tone="success">{t.saved}</StatusBadge></p>}
  {(waiting||busy||uncertain)&&<p className="bt-text" role="status"><StatusBadge tone="warning">{t.saving}</StatusBadge> {uncertain&&!busy?t.pending:''}</p>}
  {closed?<p className="bt-text">{closed}</p>:<div className="bd-scope">{roles.map(role=><Select key={role} label={t[role]} messages={t.select} value={picked[role]} disabled={busy||uncertain}
   options={[...people.map(person=>({value:person.subject_id,label:person.display_name})),...(picked[role]&&!name(picked[role])?[{value:picked[role]!,label:t.not_current_staff,disabled:true}]:[])]}
   onValueChange={value=>setChosen(current=>({...current,[role]:value}))}/>)}</div>}
  {!closed&&roles.every(role=>!!picked[role])&&reviewers.size<3&&<p className="bt-text" role="alert">{t.distinct}</p>}
  <div className="bd-actions">{!closed&&<Button raised disabled={busy||(!uncertain&&(!complete||waiting))} onClick={()=>void save()}>{uncertain?t.retry:t.save}</Button>}{reload}</div>
  {!!error&&<p className="bt-text" role="alert">{uncertain?t.pending:code?t[code]:t.refused}</p>}
 </section>;
}
