'use client';

import { Menu } from 'lucide-react';
import { Button } from '@beirut-time/ui/foundation';
import type { MouseEvent } from 'react';
import type { Locale } from '@/lib/i18n';
import type { NavEntry } from '@/registry-types';
import type { NavigationDestination } from '@/shell/navigation-icon';
import { DestinationLink } from './destination';
import { useEligibleNavigation } from './navigation';
import { SHELL_COPY } from './copy';

type Props = {entries: NavEntry[];locale: Locale;path: string;open: boolean;openMenu: (event: MouseEvent<HTMLButtonElement>) => void};

export function QuickNavigation({entries, locale, path, open, openMenu}: Props) {
  const eligible = useEligibleNavigation(entries);
  const account = eligible.some(entry => entry.id === 'private-inbox' && entry.bottom) ? 'private-inbox' : 'account';
  const tabs = (['watches', 'search', account] as const).flatMap(id => {
    const entry = eligible.find(item => item.id === id && item.bottom);
    return entry ? [{entry, icon: id satisfies NavigationDestination}] : [];
  });
  const t = SHELL_COPY[locale];
  return <nav className="bt-shell-quick" aria-label={locale === 'ar' ? 'تنقّل سريع' : 'Quick navigation'} data-bt-glance="">
    {tabs.map(({entry, icon}) => <DestinationLink key={entry.id} href={`/${locale}${entry.href}`} label={entry.label[locale]} icon={icon}
      appearance="quick" path={path} active={path === entry.href}/>)}
    <div className="bt-quick-menu-slot" data-current={open || !tabs.some(({entry}) => entry.href === path) ? '' : undefined}>
      <Button className="bt-quick-menu" variant="ghost" aria-label={t.menu} aria-haspopup="dialog" aria-expanded={open} onClick={openMenu}>
      <Menu aria-hidden="true"/><span className="bt-destination-label">{locale === 'ar' ? 'القائمة' : 'Menu'}</span>
      </Button>
    </div>
  </nav>;
}
