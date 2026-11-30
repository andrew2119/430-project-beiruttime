'use client';

import { Moon, Sun } from 'lucide-react';
import { Button } from '@beirut-time/ui/foundation';
import { markMotionInput } from '@beirut-time/ui/motion';
import { useTheme } from './theme-provider';

/** Translated action labels identify the next preference; the glyph is decorative. */
export function ThemeSwitch({lightLabel, darkLabel}: {lightLabel:string; darkLabel:string}) {
  const {theme, cycleTheme} = useTheme();
  const Icon = theme === 'light' ? Moon : Sun;
  return <Button type="button" variant="ghost" size="icon" className="bt-theme-switch" data-bt-motion-input="none" aria-label={theme === 'light' ? darkLabel : lightLabel}
    onKeyDown={event => markMotionInput(event.currentTarget, 'keyboard')}
    onPointerDown={event => markMotionInput(event.currentTarget, 'pointer')}
    onFocus={event => { if (event.currentTarget.matches(':focus-visible')) markMotionInput(event.currentTarget, 'keyboard'); }}
    onClick={() => cycleTheme()}><Icon className="bt-theme-switch-glyph" aria-hidden="true" /></Button>;
}
