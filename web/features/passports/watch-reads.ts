import { request } from '@/lib/api/client';
import { definePageRead } from '@/lib/page-speed/definition';

/** The newest passport that checks, for a watch that has one. */
export type WatchPassport = Readonly<{watch_id: string; passport_id: string; inspected_at: string; sample: boolean}>;
/** The service answers for at most this many watches at a time. */
export const WATCH_LIMIT = 50;

export async function watchPassports(ids: readonly string[], signal?: AbortSignal): Promise<WatchPassport[]> {
  const found: WatchPassport[] = [];
  for (let start = 0; start < ids.length; start += WATCH_LIMIT) {
    const asked = ids.slice(start, start + WATCH_LIMIT).map(encodeURIComponent).join(',');
    const answer = await request<{items: WatchPassport[]}>(`/api/web/v1/trust/v1/passports/watches?ids=${asked}`, {signal});
    found.push(...answer.items);
  }
  return found;
}

export const watchPassportRead = definePageRead({
  key: (watch: string) => ['passports.watch.v1', watch],
  warm: 'safe',
  ask: async (signal, watch: string) => (await watchPassports([watch], signal)).find(item => item.watch_id === watch) ?? null,
});
