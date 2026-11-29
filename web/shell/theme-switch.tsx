'use client';

import { useEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { Moon, Sun } from 'lucide-react';
import { Button } from '@beirut-time/ui/foundation';
import { requestTheme } from '@/lib/theme-request';
import { nextTheme } from '@/lib/theme';
import { useTheme } from './theme-provider';

/** Translated action labels are required; the icon is decorative. A click, a
 * tap and a key press all change the theme through the same crossfade. */
export function ThemeSwitch({lightLabel, darkLabel}: {lightLabel:string; darkLabel:string}) {
  const {theme, applyTheme} = useTheme();
  const desired = useRef(theme);
  useEffect(() => { desired.current = theme; }, [theme]);
  const Icon = theme === 'light' ? Moon : Sun;
  return <Button type="button" variant="ghost" size="icon" className="bt-theme-switch" aria-label={theme === 'light' ? darkLabel : lightLabel}
    onClick={() => {
    const next = nextTheme(desired.current);
    desired.current = next;
    requestTheme(next, value => flushSync(() => applyTheme(value)), true);
  }}><Icon className="bt-theme-switch-glyph" aria-hidden="true" /></Button>;
}
