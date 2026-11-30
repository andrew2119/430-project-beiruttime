'use client';
import { RowSkeleton } from '@beirut-time/ui/foundation';
import type { Thread } from '@contracts/contracts-comms/messages';
import type { Copy } from './copy';

export function Loading({label}:{label:string}) {
  return <div role="status" aria-busy="true" aria-label={label}><RowSkeleton/><RowSkeleton/><RowSkeleton/></div>;
}

export function threadTitle(thread:Thread, t:Copy):string {
  return thread.context?.watch_title || t[thread.kind];
}

export function threadLine(thread:Thread, t:Copy):string {
  const context = thread.context;
  if (!context) return t[thread.kind];
  if (context.counterpart) return t.withSeller.replace('{name}', context.counterpart);
  return context.role === 'seller' ? t.selling : t.buying;
}
