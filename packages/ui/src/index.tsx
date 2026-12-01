import type { ChangeEventHandler, ReactNode } from 'react';
import { CircleAlert, Inbox, LoaderCircle } from 'lucide-react';
import { cn } from './utils';
export { Button } from './button';
export { buttonVariants } from './button-variants';
export { ButtonLink } from './button-link';
export { Card } from './card';
export { AuthCard } from './auth-card';
export { AutoHeight } from './auto-height';
export { RowSkeleton } from './row-skeleton';
export { Skeleton } from './skeleton';
export { Switch } from './switch';
export { CardHead, SectionState, LoadingRows, Notice } from './patterns';
export { Input } from './input';
export { Label } from './label';
export { Checkbox } from './checkbox';
export { Radio } from './radio';
export { Select } from './select';
export type { SelectOption, SelectProps } from './select';
export { StatusBadge, StatusBadge as Badge } from './badge';
export { FilterChips } from './filter-chips';
export { AnimatedList } from './animated-list';
export * from './dialog';
export * from './dropdown-menu';
export * from './popover';
export * from './sheet';
export { ImageFrame } from './image-frame';
export { LoadingOverlay } from './loading-overlay';
export { ScrollRegion } from './scroll-region';
export { ScrollBox } from './scroll-box';
export { Toaster, toast } from './toaster';
export { DirectionProvider } from './direction-provider';
export { useDialogExit } from './dialog-exit';

/** The older text area. Every prop is named, so nothing unreviewed reaches the field. */
type TextareaProps = {
  className?: string; id?: string; name?: string; value?: string; defaultValue?: string; placeholder?: string; dir?: 'ltr' | 'rtl' | 'auto';
  rows?: number; maxLength?: number; required?: boolean; disabled?: boolean; readOnly?: boolean;
  'aria-label'?: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean; onChange?: ChangeEventHandler<HTMLTextAreaElement>;
};
export function Textarea({ className, id, name, value, defaultValue, placeholder, dir, rows, maxLength, required, disabled, readOnly, 'aria-label': label, 'aria-describedby': description, 'aria-invalid': invalid, onChange }: TextareaProps) {
  return <textarea className={cn('ui-textarea', className)} id={id} name={name} value={value} defaultValue={defaultValue} placeholder={placeholder} dir={dir}
    rows={rows} maxLength={maxLength} required={required} disabled={disabled} readOnly={readOnly} aria-label={label} aria-describedby={description} aria-invalid={invalid} onChange={onChange}/>;
}
/**
 * Explicit translated copy, rather than a second language source in the UI package.
 * The title is an h2 under the page's own h1; a page whose only content is this state passes headingLevel 1.
 * An error is announced as an alert and a wait as a status.
 */
export function State({ title, body, children, kind = 'empty', headingLevel = 2 }: { title: string; body: string; children?: ReactNode; kind?: 'empty' | 'error' | 'loading'; headingLevel?: 1 | 2 }) {
  const Icon=kind==='error'?CircleAlert:kind==='loading'?LoaderCircle:Inbox;
  const Heading=headingLevel===1?'h1':'h2';
  return <div className="pg-face state" data-kind={kind} role={kind === 'error' ? 'alert' : kind === 'loading' ? 'status' : undefined}><div className="pg-card pg-empty-card pg-face-card"><div className="pg-empty-icon" aria-hidden="true"><Icon className="size-6"/></div><Heading className="pg-empty-title">{title}</Heading><div className="pg-face-copy">{body}</div>{children && <div className="pg-face-actions">{children}</div>}</div></div>;
}
export function BidiReference({ children }: { children: ReactNode }) { return <bdi dir="ltr">{children}</bdi>; }
