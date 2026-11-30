'use client';
import { usePageRead } from '@/lib/page-speed/read';
import type { PageRead } from '@/lib/page-speed/definition';

export function usePrivateRead<T>(read:PageRead<T>|null) {
  const answer=usePageRead(read);
  const denied=typeof answer.error==='object'&&answer.error!==null&&'status' in answer.error&&[401,403].includes(Number(answer.error.status));
  return {...answer,data:read&&!denied?answer.data:undefined};
}
