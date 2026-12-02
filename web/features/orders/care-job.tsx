'use client';
import { authenticatedRequest } from '@/features/identity/session';
import { ApiError, request } from '@/lib/api/client';
import { definePageRead } from '@/lib/page-speed/definition';
import { usePageRead } from '@/lib/page-speed/read';
import type { Order } from '@contracts/contracts-orders/allocation';
import type { AssessedQuote } from '@contracts/contracts-pricing/quotes/assessed';

/*
 * A care job (servicing or customization) is paid for on the customer's own watch. Orders keeps
 * no name for that watch and its listing id is a stand-in the catalog never holds, so a job is
 * named by its kind and its shop, with the shop's diagnosis from the quote the buyer accepted.
 */
export type CareKind = 'service_job'|'customization_job';
export const isCareJob = (kind:string|null|undefined):kind is CareKind => kind==='service_job'||kind==='customization_job';
export type CareJobFacts = {shop:string|null;diagnosis:string|null};

const pricing='/api/web/v1/pricing/v1';
const words={
  en:{service_job:'Service job',customization_job:'Customization job',at:'{kind} at {shop}',diagnosis:'Shop diagnosis'},
  ar:{service_job:'طلب خدمة',customization_job:'طلب تخصيص',at:'{kind} لدى {shop}',diagnosis:'تشخيص المتجر'},
} as const;

async function shopOf(signal:AbortSignal,organization:string|null) {
  if (!organization) return null;
  const record=await request<{public_name?:unknown}>(`/api/web/v1/identity/v1/businesses/${encodeURIComponent(organization)}`,{signal}).catch(()=>null);
  return typeof record?.public_name==='string'&&record.public_name.trim()?record.public_name.trim():null;
}

async function diagnosisOf(signal:AbortSignal,scope:string,quote:string) {
  // Every care job that exists carries a repair quote, so the repair desk is asked first for any kind; the brand desk
  // is kept for a job whose quote is a brand one. A desk that does not hold the quote answers 404, which the page logs.
  for (const desk of ['repair-quotes','brand-quotes']) {
    try {
      const answer=await authenticatedRequest<AssessedQuote>(`${pricing}/${desk}/${encodeURIComponent(quote)}`,{signal,accessFingerprint:scope});
      return typeof answer.diagnosis==='string'&&answer.diagnosis.trim()?answer.diagnosis.trim():null;
    } catch (error) {
      if (signal.aborted) throw error;
      // Only "not at this desk" is worth asking the other one.
      if (!(error instanceof ApiError&&error.status===404)) return null;
    }
  }
  return null;
}

/** The shop and diagnosis of one of the buyer's care jobs, read from the job's own order. */
export const careJobRead=definePageRead({
  key:(scope:string,order:string)=>['care-job.v1',scope,order],warm:'open-only',
  ask:async(signal:AbortSignal,scope:string,id:string):Promise<CareJobFacts>=>{
    const {order}=await authenticatedRequest<{order:Order}>(`/api/web/v1/orders/v1/orders/${encodeURIComponent(id)}`,{signal,accessFingerprint:scope});
    const kind=order.order_kind;
    if (!isCareJob(kind)) return {shop:null,diagnosis:null};
    const [shop,diagnosis]=await Promise.all([shopOf(signal,order.organization_id),diagnosisOf(signal,scope,order.quote_id)]);
    return {shop,diagnosis};
  },
});

/** A care job's name: its kind, and its shop once that is known. */
export function careJobName(kind:CareKind,shop:string|null|undefined,locale:'en'|'ar') {
  const t=words[locale];
  return shop?t.at.replace('{kind}',t[kind]).replace('{shop}',shop):t[kind];
}

/** Reads a care job's facts; for anything else it asks nothing. */
export function useCareJob(scope:string|null|undefined,orderId:string,kind:string|null|undefined) {
  const care=isCareJob(kind);
  return usePageRead(care&&scope?careJobRead(scope,orderId):null);
}

/** The shop's diagnosis, said as the shop's own words, or nothing when it cannot be read.
 * In the buyer's workspace it reads as one of that page's notes. */
export function CareDiagnosis({diagnosis,locale,note=false}:{diagnosis:string|null|undefined;locale:'en'|'ar';note?:boolean}) {
  if (!diagnosis) return null;
  return <p className={note?'buyer-note':'bt-caption'}>{words[locale].diagnosis}: <bdi>{diagnosis}</bdi></p>;
}
