'use client';
import { useSyncExternalStore } from 'react';
import { ImageFrame } from '@beirut-time/ui/foundation';

/**
 * The Beirut Time logo options under review. `current` is today's mark and stays the default;
 * the others are the captain's candidates: a wordmark with a watch on top, the emblem drawn from
 * the 3D watch model (a still of the model, /brand/logo-emblem.png), and a flat mark that stays
 * crisp down to favicon size (/brand/logo-flat-16.svg and -32.svg).
 * The option comes from NEXT_PUBLIC_BT_LOGO, or `?logo=` on any page so the three can be compared.
 */
export const LOGO_VARIANTS = ['current', 'wordmark', 'emblem', 'flat'] as const;
export type LogoVariant = typeof LOGO_VARIANTS[number];

const known = (value?: string | null): LogoVariant | null => (LOGO_VARIANTS as readonly string[]).includes(value ?? '') ? value as LogoVariant : null;
const configured: LogoVariant = known(process.env.NEXT_PUBLIC_BT_LOGO) ?? 'current';
const subscribe = (change: () => void) => { addEventListener('popstate', change); return () => removeEventListener('popstate', change); };

/** The logo option in force: the address's `?logo=` choice after hydration, otherwise the configured one. */
export function useLogoVariant(): LogoVariant {
  return useSyncExternalStore(subscribe, () => known(typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('logo')) ?? configured, () => configured);
}

function CurrentMark() {
  return <svg className="bt-brand-mark" viewBox="0 0 43 32" fill="currentColor" aria-hidden="true"><rect x="16" y="1" width="11" height="6.5" rx="1"/><rect x="16" y="24.5" width="11" height="6.5" rx="1"/><rect x="32" y="13" width="4" height="6" rx="1"/><g fill="none" stroke="currentColor"><circle cx="21.5" cy="16" r="10" strokeWidth="3"/><path d="M21.5 11v5l3.5 2" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"/></g></svg>;
}

/** The flat mark: whole-pixel shapes on a 32 grid, the same drawing as the favicon files. */
function FlatMark() {
  return <svg className="bt-logo-flat" viewBox="0 0 32 32" aria-hidden="true">
    <path fill="currentColor" d="M10 0h12v6H10zM10 26h12v6H10zM27 13h4v6h-4z"/>
    <circle fill="currentColor" cx="16" cy="16" r="12"/><circle className="bt-logo-flat-dial" cx="16" cy="16" r="9"/>
    <path fill="currentColor" d="M15 8h2v3h-2zM15 21h2v3h-2zM8 15h3v2H8zM21 15h3v2h-3zM15 10h2v7h-2zM16 15h5v2h-5z"/>
  </svg>;
}

/** A small watch face that sits on top of the wordmark, its crown pointing up. */
function CrownWatch() {
  return <svg className="bt-logo-crown" viewBox="0 0 24 14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
    <path d="M10.5 1h3v2.5" strokeLinecap="square"/><circle cx="12" cy="8.5" r="4.75"/><path d="M12 6v2.5l1.75 1" strokeLinecap="round"/>
  </svg>;
}

/** The logo for the given option; the name is always real text so it reads and translates. */
export function BrandLogo({ name, variant }: { name: string; variant: LogoVariant }) {
  if (variant === 'wordmark') return <span className="bt-logo" data-logo="wordmark"><CrownWatch/><span>{name}</span></span>;
  if (variant === 'emblem') return <span className="bt-logo" data-logo="emblem"><span className="bt-logo-emblem">
    <ImageFrame src="/brand/logo-emblem.png" alt="" width={32} height={32} priority placeholder={<FlatMark/>} /></span><span>{name}</span></span>;
  if (variant === 'flat') return <span className="bt-logo" data-logo="flat"><FlatMark/><span>{name}</span></span>;
  return <><CurrentMark/><span>{name}</span></>;
}
