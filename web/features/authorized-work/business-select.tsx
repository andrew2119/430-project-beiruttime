'use client';
import { Select, formatNumber } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { businessLabel } from '@/shell/business-name';
import { usePageRead } from '@/lib/page-speed/read';
import { businessNamesRead } from './read';
import { chooserCopy } from './business-select-copy';

/** The member's businesses, each by its public name; hidden when there is nothing to choose. */
export default function BusinessSelect({ id, organizations, value, onValueChange, disabled = false }: {
  id: string; organizations: string[]; value: string; onValueChange: (organization: string) => void; disabled?: boolean }) {
  const locale = useLocale(); const t = chooserCopy[locale];
  const names = usePageRead(organizations.length > 1 ? businessNamesRead(organizations.join(',')) : null).data;
  if (organizations.length < 2) return null;
  // Until a name is read, or if it cannot be, the business goes by its place in the list. Its reference is never shown.
  const options = organizations.map((organization, index) => {
    const name = names?.[organization];
    return { value: organization, label: name ? businessLabel(name, locale) : `${t.business} ${formatNumber(index + 1, locale)}` };
  });
  return <Select id={id} label={t.business} value={value} onValueChange={onValueChange} disabled={disabled} messages={t.select} options={options}/>;
}
