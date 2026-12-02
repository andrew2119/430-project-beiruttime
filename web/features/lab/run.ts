import { request } from '@/lib/api/client';
import type { RunSet } from '@/features/identity/sample-accounts';
import { readLabKey } from './key';

const runs = '/api/web/v1/identity/v1/demo-entry/runs';

/** Starts the story from its beginning: asks the demo for a fresh set of sample people and starting
 * records, with the kit key, and answers the new run's set. Nothing earlier is erased. The key travels
 * in the request body only, never in an address, and is never shown or logged. Null when no key is kept. */
export async function startStoryRun(): Promise<RunSet | null> {
  const key = readLabKey();
  if (!key) return null;
  const answer = await request<{ set: RunSet }>(runs, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) });
  return answer.set;
}
