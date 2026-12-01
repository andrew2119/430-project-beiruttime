'use client';

import { useState } from 'react';
import { Download } from 'lucide-react';
import { Button, PopoverSheet, PopoverSheetTrigger, PopoverSheetContent } from '@beirut-time/ui/foundation';
import { useInstallPrompt } from '../install-prompt-provider';
import { messages, type Locale } from '@/lib/i18n';

export function ShellInstall({locale}: {locale: Locale}) {
  const {canInstall, promptInstall, isStandalone, isIOS} = useInstallPrompt();
  const [open, setOpen] = useState(false), t = messages(locale);
  if (isStandalone || !canInstall && !isIOS) return null;
  const glyph = <Download className="bt-shell-foot-glyph" aria-hidden="true"/>;
  if (canInstall) return <Button variant="ghost" className="bt-destination bt-destination-foot" onClick={() => void promptInstall()}>{glyph}{t.install}</Button>;
  return <PopoverSheet open={open} onOpenChange={setOpen}><PopoverSheetTrigger label={t.install} className="bt-destination bt-destination-foot">{glyph}{t.install}</PopoverSheetTrigger>
    <PopoverSheetContent label={t.install} closeLabel={locale === 'ar' ? 'إغلاق' : 'Close'}><p className="bt-text">{t.iosInstall}</p></PopoverSheetContent>
  </PopoverSheet>;
}
