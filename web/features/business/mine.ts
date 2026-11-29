'use client';
import { definePageRead } from '@/lib/page-speed/definition';
import { usePageRead } from '@/lib/page-speed/read';
import { useAccessContext } from '@/shell/access-context';
import { businessRequest } from './transport';

/** A business the signed-in person currently works for, with their own role in it. */
export type MyBusiness = {
  id: string; name: string; kind: 'dealer' | 'brand'; role: 'owner' | 'colleague'; capabilities: string[];
};

export const myBusinessesRead = definePageRead({
  key: (access: string) => ['business-v2', 'mine', access],
  warm: 'open-only',
  ask: (signal, access: string) => {
    void access;
    return businessRequest<{ items: MyBusiness[]; total: number }>('/v2/businesses/mine', { signal });
  },
});

export function useMyBusinesses(enabled = true) {
  const access = useAccessContext();
  return usePageRead(enabled && access.fingerprint ? myBusinessesRead(access.fingerprint) : null);
}

/** Names a held business for a picker; an isolated reference stands in only until names arrive. */
export function useBusinessLabel(enabled = true) {
  const mine = useMyBusinesses(enabled);
  return (id: string) => mine.data?.items.find(item => item.id === id)?.name ?? `\u2066${id}\u2069`;
}
