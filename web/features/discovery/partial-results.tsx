'use client';

import { Button } from '@beirut-time/ui';
import { useLocale } from '@/shell/locale-context';
import en from './en.json';
import ar from './ar.json';

export function PartialResults({ retry, pending }: { retry: () => void; pending: boolean }) {
  const t = useLocale() === 'ar' ? ar : en;
  return <div className="notice">
    <p role="status">{t.partialResults}</p>
    <Button size="sm" onClick={retry} disabled={pending}>{t.retry}</Button>
  </div>;
}
