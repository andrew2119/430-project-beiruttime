'use client';

import { useEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { Moon, Sun } from 'lucide-react';
import { Segmented } from '@beirut-time/ui/foundation';
import { requestTheme } from '@/lib/theme-request';
import { parseTheme } from '@/lib/theme';
import { useTheme } from './theme-provider';

/** The shared toggle between the light and dark themes. Each option is named by its
 * translated label and drawn with a decorative glyph. A click, a tap and an arrow key
 * all change the theme through the same crossfade. */
export function ThemeSwitch({label, lightLabel, darkLabel, locale}: {label?:string; lightLabel:string; darkLabel:string; locale?:'en'|'ar'}) {
  const {theme, applyTheme} = useTheme();
  const desired = useRef(theme);
  useEffect(() => { desired.current = theme; }, [theme]);
  return <Segmented className="bt-theme-switch" label={label ?? `${lightLabel}, ${darkLabel}`} value={theme} locale={locale}
    options={[
      {value:'light', label:<Sun className="bt-theme-switch-glyph" aria-hidden="true"/>, 'aria-label':lightLabel},
      {value:'dark', label:<Moon className="bt-theme-switch-glyph" aria-hidden="true"/>, 'aria-label':darkLabel},
    ]}
    onValueChange={value => {
      const next = parseTheme(value);
      if (next === desired.current) return;
      desired.current = next;
      requestTheme(next, chosen => flushSync(() => applyTheme(chosen)), true);
    }}/>;
}
