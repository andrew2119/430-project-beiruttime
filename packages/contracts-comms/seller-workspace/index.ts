export const sections = ['listings', 'bids', 'offers', 'questions', 'sales'] as const;
export type SectionName = typeof sections[number];
export type SaleTab = 'draft'|'live'|'sold'|'withdrawn';
export type SummaryRow = {
  id:string; watch_id:string; seller_id:string; organization_id:string|null;
  revision:number; title:string; state:'ready'|'pending'|'held'|'released';
  tab:SaleTab; amount_minor:number|null; currency:'USD';
  pending_reason:'source_pending'|'support_review'|null; next_actor:string|null; operation_id:string|null; next_review_at:string|null; is_demo:boolean;
};
export type Summary = {schema_version:2; actor_id:string; organization_id:string|null;
  items:SummaryRow[]; total:number; next_cursor:string|null};
export type Section = {state:'available'|'unavailable'; data:Summary|null};
export type Workspace = {schema_version:2; actor_id:string; organization_id:string|null;
  as_of:string; sections:Record<SectionName,Section>};
export type ActionSection = 'bids'|'offers'|'questions';
export type RecordAction = 'decline'|'reply';
export type ActionRecord = {schema_version:2;actor_id:string;organization_id:string|null;
  section:ActionSection;row:SummaryRow;actions:RecordAction[]};
export type ActionCommand = {operation_id:string;expected_revision:number;watch_id:string;action:RecordAction;text:string};
