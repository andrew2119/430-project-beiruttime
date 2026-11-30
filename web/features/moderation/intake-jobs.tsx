'use client';
import { useState } from 'react';
import { formatDateTime } from '@beirut-time/ui/foundation';
import type { WorkJob, WorkJobsPage } from '@contracts/contracts-service/authorized-work/v1';
import { requestReference } from '../authorized-work/reference';
import { useResource } from './common';

/** The business's accepted jobs, newest first, so an intake names its job by choosing it. */
export function useIntakeJobs(token:string,query:string) {
  const [cursors,setCursors]=useState<(string|null)[]>([null]);
  const cursor=cursors.at(-1);
  const resource=useResource<WorkJobsPage>(token,'service-operations','authorized-work/jobs'+query+'&limit=50'+(cursor?'&cursor='+encodeURIComponent(cursor):''));
  const next=resource.data?.next_cursor;
  return {...resource,items:resource.data?.items??[],
    older:next?()=>setCursors([...cursors,next]):null,
    newer:cursors.length>1?()=>setCursors(cursors.slice(0,-1)):null};
}

/** A job in a person's words: what kind, when it was agreed and the short request reference the work page shows. */
export function jobLabel(job:WorkJob,locale:'en'|'ar',t:(key:string)=>string) {
  return [t(job.order_kind==='customization_job'?'intakePersonalJob':'intakeServiceJob'),formatDateTime(job.created_at,locale),
    ...(job.request_id?[requestReference(job.request_id)]:[])].join(' · ');
}
