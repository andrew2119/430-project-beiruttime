'use client';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import type { Locale } from '@/lib/i18n';

/** How a back control reads aloud: "Back to" and the place, lower-cased in English as in running text. */
export const backTo = (locale: Locale, place: string) => locale === 'ar' ? `العودة إلى ${place}` : `Back to ${place.charAt(0).toLowerCase()}${place.slice(1)}`;

/** Where a page goes back to. With no place yet the control waits, disabled, as a bare "Back". */
export type Back = { href: string; place?: string; disabled?: boolean };

/** The one way back from a page, drawn in the page header's lead slot: an arrow and the place it returns to, read aloud as "Back to" that place. */
export function BackControl({ locale, href, place, disabled = false }: Back & { locale: Locale }) {
  return <Link href={href} className="hx-back bt-back-control bt-pressable" aria-label={place ? backTo(locale, place) : undefined}
    aria-disabled={disabled || undefined} tabIndex={disabled ? -1 : undefined} prefetch={disabled ? false : undefined}
    onClick={disabled ? event => event.preventDefault() : undefined}>
    <ArrowLeft className="bt-directional" aria-hidden="true"/><span>{place ?? (locale === 'ar' ? 'العودة' : 'Back')}</span>
  </Link>;
}
