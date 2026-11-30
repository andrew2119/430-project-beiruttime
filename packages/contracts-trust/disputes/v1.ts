export type DisputeState = 'hold_pending'|'open'|'responded'|'refund_pending'|'release_pending'|'refunded'|'released'|'denied';
export type Evidence = {reference:string;sha256:string;size:number;media_type:'image/jpeg'|'image/png'|'application/pdf'};
export type Command = {schema_version:'disputes.v1';operation_id:string;subject_id:string;organization_id:string|null;expected_revision:number;source_revision:number;assignment_revision:number;kind:'open'|'respond'|'refund'|'release';reason:string;evidence:Evidence[];amount_minor:number};
export type Result = {schema_version:'disputes.v1';operation_id:string;subject_id:string;watch_id:string;actor_id:string;organization_id:string|null;expected_revision:number;state:DisputeState;revision:number;pending_reason:string|null;next_actor:string;next_action:string;next_review_at:string;closing_at:string;financial_operation_id:string|null;amount_minor:number;currency:'USD'};
export type Kind = 'private_watch'|'business_watch';
/** Orders holds no titles: a screen names the watch from the catalog by listing_id. */
export type OrderChoice = {subject_id:string;watch_id:string;listing_id:string|null;watch_title:string|null;role:'buyer'|'seller';organization_id:string|null;kind:Kind;principal_minor:number;received_at:string|null;closing_at:string|null;case_state:DisputeState|null};
export type OrderChoices = {items:OrderChoice[];next_offset:number|null};
export type CaseSummary = {subject_id:string;watch_id:string;listing_id:string|null;watch_title:string|null;role:'buyer'|'seller'|'responder'|'reviewer';state:DisputeState;revision:number;reviewer_assigned:boolean;amount_minor:number;principal_minor:number;closing_at:string;updated_at:string};
export type Cases = {schema_version:'disputes.v1';items:CaseSummary[];next_offset:number|null};
export type Role = 'buyer'|'seller'|'responder'|'reviewer';
export type CaseDetail = Result & {viewer_role:Role;opened_by:'buyer'|'seller'|'responder';reason:string;evidence:Evidence[];response:{reason:string;evidence:Evidence[];by:Role;at:string}|null;decision:{kind:'refund'|'release';reason:string;evidence:Evidence[];at:string}|null};
export type WaitingReason = 'not_paid'|'not_received'|'inspection_required';
/** One order's current record. waiting_reason is why a case cannot open yet; it is null once a case exists. */
export type Context = {schema_version:'disputes.v1';subject_id:string;watch_id:string;listing_id:string|null;watch_title:string|null;kind:Kind;role:Role;source_revision:number;assignment_revision:number;reviewer_assigned:boolean;expected_revision:number;principal_minor:number;currency:'USD';received_at:string|null;closing_at:string|null;waiting_reason:WaitingReason|null;actions:Command['kind'][];case:CaseDetail|null};
