export type WorkState = 'recorded' | 'pending' | 'paused';
export type WorkOperation = {
  schema_version: 'authorized-work.v1'; operation_id: string; subject_id: string;
  watch_id: string; actor_id: string; organization_id: string; expected_revision: number;
  source_revision:number; quote_id:string; quote_revision:number; policy_revision:number;
  state: WorkState; revision: number; pending_reason: string | null;
  next_actor: string; next_review_at: string; release_eligible: false;
};
export type WorkContext = {
  subject_id: string; watch_id: string; actor_id: string; organization_id: string;
  expected_revision: number; source_revision: number; quote_id: string;
  quote_revision: number; policy_revision: number;
  responsible_actor_id:string; server_now: string; accepted_lines: { id: string; label: string }[];
};
export type WorkPayment = 'paid_held' | 'pending' | 'unpaid' | 'expired' | 'expired_review';
export type HoldKind = 'consent_withdrawn' | 'loss' | 'damage' | 'material_change';
export type WorkJob = {
  id: string; watch_id: string; order_kind: string; payment_state: WorkPayment;
  custody: boolean; held: boolean; created_at: string; request_id?: string;
  /** Why the job is held: the kind of its latest hold, null when it is not held or only paused in service-operations. */
  hold_kind?: HoldKind | null;
  /** When that hold was recorded. */
  held_since?: string | null;
  /** Orders' latest arrival record of the watch, so intake can confirm it without anyone typing a reference. */
  custody_receipt_id?: string;
  /** Present when the job's work passed its quality check and nothing was recorded or repriced since. */
  quality_passed?: true;
};
export type WorkJobsPage = { items: WorkJob[]; next_cursor: string | null };
export type QualityStatus = 'work_open' | 'awaiting_check' | 'reopened' | 'passed' | 'paused';
export type QualityBlock = 'read_only' | 'paused' | 'unpaid' | 'work_not_complete' | 'already_passed' | 'own_work';
export type QualityTest = { name: string; result: string; passed: boolean };
export type QualityFinding = { note: string; passed: boolean };
/** A second staff member's check of finished work. It records nothing about where the watch is. */
export type QualityCheck = {
  schema_version: 'authorized-work.v1'; operation_id: string; expected_revision: number;
  tests: QualityTest[]; condition: QualityFinding; fit: QualityFinding; returned_parts: QualityFinding;
};
export type QualityRecord = Omit<QualityCheck, 'schema_version' | 'operation_id' | 'expected_revision'> & {
  checked_at: string; by_you: boolean; passed: boolean;
};
export type QualityStanding = {
  subject_id: string; status: QualityStatus; blocked: QualityBlock | null; revision: number;
  return_parts: { reference: string; quantity: number; disposition: 'removed_return' | 'unused_return' }[];
  checks: QualityRecord[];
};
