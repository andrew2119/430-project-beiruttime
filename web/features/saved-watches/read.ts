import { definePageRead } from '@/lib/page-speed/definition';
import { authenticatedRequest } from '@/features/identity/session';
import type { SavedAlertList, SavedList, SavedRecord } from '@contracts/contracts-comms/saved-watches';
export const savedBase = '/api/web/v1/communications/v1/saved-watches';
export const savedRead = definePageRead({
  key: (access:string, offset:number) => ['saved-watches.v1', access, offset],
  ask: (signal:AbortSignal, access:string, offset:number) => authenticatedRequest<SavedList>(`${savedBase}?offset=${offset}&limit=20`, {signal, accessFingerprint:access}),
  warm: 'open-only',
  fresh: 0,
});
export const savedAlertsRead = definePageRead({
  key: (access:string, offset:number) => ['saved-watch-alerts.v1', access, offset],
  ask: (signal:AbortSignal, access:string, offset:number) => authenticatedRequest<SavedAlertList>(`${savedBase}/alerts?offset=${offset}&limit=10`, {signal, accessFingerprint:access}),
  warm: 'open-only',
  fresh: 0,
});
export const savedRecordRead = definePageRead({
  key: (access:string, watch:string) => ['saved-watch-record.v1', access, watch],
  ask: (signal:AbortSignal, access:string, watch:string) => authenticatedRequest<SavedRecord>(`${savedBase}/${encodeURIComponent(watch)}`, {signal, accessFingerprint:access}),
  warm: 'open-only',
  fresh: 0,
});
