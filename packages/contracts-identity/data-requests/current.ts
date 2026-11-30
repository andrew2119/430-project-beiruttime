export type DeletionState = { schema_version: 1; state: 'none' | 'requested'; requested_at: string | null };
export type DeletionCommand = { action: 'request' | 'withdraw'; password: string };
export type ExportCommand = { password: string };
/** The member's own identity records; each list says when it was cut short. */
export type IdentityExport = { schema_version: 1; created_at: string; deletion: DeletionState } & Record<string, unknown>;
