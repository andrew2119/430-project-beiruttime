'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type MouseEvent } from 'react';
import type { Locale } from '@/lib/i18n';
import { GUEST_LANDING, landingHref, useLanding } from '@/shell/foundation/landing';

/** The address a plain click was made on, by a mark that did not yet know its
 * landing. Shared by every mark on the page, because the phone menu closes, and
 * drops its own mark, on the same click. The click is followed only while the
 * person is still on that address: going elsewhere meanwhile drops it. */
let heldFrom: string | null = null;
/** Whether a mark is holding a click for the person's landing. */
export const brandClickHeld = () => heldFrom != null;

/** The brand mark opens the person's landing page directly, never the bare
 * address. In the moment before the session answers it points at the guest's
 * landing, and a plain click waits for the person's own answer instead. */
export function Brand({ locale, label }: { locale: Locale; label: string }) {
  const landing = useLanding(), router = useRouter(), path = usePathname();
  const href = landingHref(locale, landing ?? GUEST_LANDING);
  useEffect(() => {
    if (!landing || heldFrom == null) return;
    const from = heldFrom; heldFrom = null;
    if (from === path) router.push(href);
  }, [landing, href, router, path]);
  const click = (event: MouseEvent<HTMLAnchorElement>) => {
    if (landing || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault(); heldFrom = path;
  };
  return <Link href={href} prefetch={landing != null} onClick={click} className="bt-shell-brand bt-pressable"><svg className="bt-brand-mark" viewBox="0 0 43 32" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M17 7V2h9v5M17 25v5h9v-5"/><circle cx="21.5" cy="16" r="10"/><path d="M21.5 10v6l4 2M32 14h2v4h-2"/></svg><span>{label}</span></Link>;
}
