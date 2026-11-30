import type { ReactNode } from 'react';
import { cn } from './utils';

/** The compatibility card draws the foundation card recipe (`bt-card`) on its
 * own section, because its callers still name it with a role and carry the
 * page's own data attributes; the `ui-card` hook stays for page sheets. */
export function Card({ className, children, id, role, 'aria-label': label, 'aria-labelledby': labelledBy, 'data-offer-id': offerId, 'data-connection': connection }: { className?: string; children?: ReactNode; id?: string; role?: 'status' | 'region' | 'group'; 'aria-label'?: string; 'aria-labelledby'?: string; 'data-offer-id'?: string; 'data-connection'?: string }) {
  return <section id={id} role={role} aria-label={label} aria-labelledby={labelledBy} data-offer-id={offerId} data-connection={connection} className={cn('bt-card ui-card', className)}>{children}</section>;
}
