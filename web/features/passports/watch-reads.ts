import { request } from '@/lib/api/client';
import { definePageRead } from '@/lib/page-speed/definition';

/** The newest passport that checks, for a watch that has one. */
export type WatchPassport = Readonly<{watch_id: string; passport_id: string; inspected_at: string; sample: boolean}>;

/** One page of watches at most: the service answers for up to fifty. */
export async function watchPassports(ids: readonly string[], signal?: AbortSignal): Promise<WatchPassport[]> {
  if (!ids.length) return [];
  const asked = ids.map(encodeURIComponent).join(',');
  return (await request<{items: WatchPassport[]}>(`/api/web/v1/trust/v1/passports/watches?ids=${asked}`, {signal})).items;
}

export const watchPassportRead = definePageRead({
  key: (watch: string) => ['passports.watch.v1', watch],
  warm: 'safe',
  ask: async (signal, watch: string) => (await watchPassports([watch], signal)).find(item => item.watch_id === watch) ?? null,
});
