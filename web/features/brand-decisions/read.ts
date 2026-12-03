import { definePageRead } from '@/lib/page-speed/definition';
import { authenticatedRequest } from '@/features/identity/session';
import { optionsApi } from '@/features/brand-options/api';
import { movementPath } from '@/features/service-directory/api';
import { request } from '@/lib/api/client';
import { decisionGate, readinessGate } from './read-gate';
import type { MovementPage } from '@/features/service-directory/reads';
import type { Movement } from '@contracts/contracts-service/directory';
import type { BrandRequest } from '@contracts/contracts-catalog/request-drafts/v2';
import type { DecisionReadiness } from '@contracts/contracts-catalog/brand-decisions/v1';

export type Decision={id?:string;status:'not_decided'|'pending'|'approved'|'rejected'|'denied';request_revision:number;execution_authority:false;code?:string};
export type Mounting={case:string;dial:string;hands:string;functions:string[]};
export const ruleStatuses=['valid','incompatible','parts_unavailable','manual_assessment'] as const;
export type RuleStatus=typeof ruleStatuses[number];
export type RuleBody={expected_revision:number;base_model:string;caliber:string;option_ids:string[];option_revisions:Record<string,number>;mounting:Mounting;status:RuleStatus;reason:string};
export type Rule={id:string;revision:number;option_ids:string[];base_model:string;caliber:string;mounting:Mounting;status:RuleStatus;reason:string};

const root='/api/web/v1/catalog/v1';
export function scoped(value:string,organization:string){return root+value+(value.includes('?')?'&':'?')+'organization_id='+encodeURIComponent(organization);}

/** Each workspace's own public record names it, however long the public directory grows. */
export const workspaceNamesRead=definePageRead({
  key:(organizations:string)=>['brand-workspace-labels',organizations],warm:'open-only',
  ask:async(signal,organizations)=>({items:(await Promise.all(organizations.split(',').map(id=>request<{id:string;public_name:string}>(`/api/web/v1/identity/v1/businesses/${encodeURIComponent(id)}`,{signal}).catch(()=>null)))).filter((item):item is {id:string;public_name:string}=>item!==null)}),
});
export const requestsRead=definePageRead({
  key:(fingerprint:string,organization:string,before:string|null)=>['brand-requests',fingerprint,organization,before],warm:'open-only',fresh:0,
  ask:(signal,fingerprint,organization,before)=>authenticatedRequest<{items:BrandRequest[];next_cursor:string|null}>(scoped('/customization-requests'+(before?'?before='+encodeURIComponent(before):''),organization),{signal,accessFingerprint:fingerprint}),
});
export const decisionRead=definePageRead({
  key:(fingerprint:string,organization:string,id:string,revision:number)=>['brand-decision',fingerprint,organization,id,revision],warm:'open-only',fresh:0,
  ask:(signal,fingerprint,organization,id)=>decisionGate(()=>authenticatedRequest<Decision>(scoped(`/customization-requests/${id}/decision`,organization),{signal,accessFingerprint:fingerprint}),signal),
});
export const readinessRead=definePageRead({
  key:(fingerprint:string,organization:string,id:string,revision:number)=>['brand-decision-ready',fingerprint,organization,id,revision],warm:'open-only',fresh:0,
  ask:(signal,fingerprint,organization,id)=>readinessGate(()=>authenticatedRequest<DecisionReadiness>(scoped(`/customization-requests/${id}/decision-readiness`,organization),{signal,accessFingerprint:fingerprint}),signal),
});
export const rulesRead=definePageRead({
  key:(fingerprint:string,organization:string)=>['compatibility-rules',fingerprint,organization],warm:'open-only',fresh:0,
  ask:(signal,fingerprint,organization)=>authenticatedRequest<{items:Rule[]}>(scoped(`/brands/${organization}/compatibility`,organization),{signal,accessFingerprint:fingerprint}),
});
export const optionCatalogRead=definePageRead({
  key:(fingerprint:string,organization:string)=>['brand-option-catalog',fingerprint,organization],warm:'open-only',fresh:0,
  ask:(signal,_fingerprint,organization)=>optionsApi.catalog(organization,signal),
});
/** A rule names one movement, so the whole bounded movement list is read before offering a choice. */
export const movementChoicesRead=definePageRead({
  key:(organization:string)=>['brand-movement-choices',organization],warm:'open-only',fresh:0,
  ask:async(signal,organization)=>{
    const items:Movement[]=[];let after:string|null=null,pages=0;
    do{
      const page:MovementPage=await request<MovementPage>(`${movementPath}?brand_id=${organization}${after?`&after=${after}`:''}`,{signal});
      items.push(...page.items);after=page.next_after;pages+=1;
    }while(after&&pages<20);
    return {items,partial:!!after};
  },
});
