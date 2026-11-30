'use client';
import { Button, State, formatNumber } from '@beirut-time/ui/foundation';
import { businessLabel } from '@/shell/business-name';
import { useLocale } from '@/shell/locale-context';
import ar from './ar.json';
import en from './en.json';
import { useMyBusinesses } from './mine';

/** Names the held businesses offered in a picker. A reference is never printed: a business
 * whose name is not known cannot be picked, and choices that would read alike are numbered. */
export function useBusinessChoices(ids: readonly string[]) {
  const mine = useMyBusinesses(ids.length > 0), locale = useLocale(), words = locale === 'ar' ? ar : en;
  const named = ids.map(value => {
    const name = mine.data?.items.find(item => item.id === value)?.name;
    return name ? { value, label: businessLabel(name, locale), disabled: false }
      : { value, label: mine.isPending ? words.businessNameLoading : words.businessNameUnavailable, disabled: true };
  });
  const choices = named.map((choice, index) => named.some(other => other !== choice && other.label === choice.label)
    ? { ...choice, label: `${choice.label} (${formatNumber(index + 1, locale)})` } : choice);
  return { choices, failed: mine.isError && !mine.data, retry: () => { void mine.refetch(); } };
}

/** Says that the names did not arrive, and asks for them again. */
export function BusinessNamesNotice({ failed, retry }: { failed: boolean; retry: () => void }) {
  const words = useLocale() === 'ar' ? ar : en;
  return failed ? <State kind="error" title={words.businessNamesFailed} body={words.businessNamesFailedBody}>
    <Button raised variant="outline" onClick={retry}>{words.retry}</Button>
  </State> : null;
}
