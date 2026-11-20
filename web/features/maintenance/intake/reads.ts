import { definePageRead } from '@/lib/page-speed/definition';
import { call } from '../common';
import type { IntakeCommandV1 } from '@contracts/contracts-service/intake/v1';
export type Summary={id:string;order_id:string;revision:number;state:string};
export type Detail=Summary & {private_record:Omit<IntakeCommandV1,'order_id'|'custody_receipt_id'>;custody_receipt_id:string|null;diagnosis_allowed:boolean;custody_verification:string};
export const intakeRead=definePageRead({key:(scope:string,organization:string,offset:number)=>['maintenance-intake',scope,organization,offset],warm:'open-only',fresh:0,
  ask:(signal:AbortSignal,scope:string,organization:string,offset:number)=>call<{items:Summary[];total:number;next_offset:number|null}>(scope,`intake/records?organization_id=${encodeURIComponent(organization)}&offset=${offset}`,{signal})});
export const detailRead=definePageRead({key:(scope:string,organization:string,id:string)=>['maintenance-intake-detail',scope,organization,id],warm:'open-only',fresh:0,
  ask:(signal:AbortSignal,scope:string,organization:string,id:string)=>call<Detail>(scope,`intake/records/${encodeURIComponent(id)}?organization_id=${encodeURIComponent(organization)}`,{signal})});
