'use client';

import { useId } from 'react';
import type { FocusEventHandler, KeyboardEventHandler, MouseEventHandler, PointerEventHandler, ReactNode, Ref } from 'react';
import Link from 'next/link';
import { markMotionInput } from '../motion-tokens';
import { cn } from '../utils';

export type ButtonVariant = 'default' | 'outline' | 'ghost' | 'destructive';
export type ButtonSize = 'default' | 'sm' | 'icon' | 'icon-sm';
type ActionProps = {
  children: ReactNode; className?: string; variant?: ButtonVariant; size?: ButtonSize; raised?: boolean;
  disabled?: boolean; busy?: boolean; success?: boolean; id?: string;
  'aria-label'?: string; 'aria-describedby'?: string; 'aria-expanded'?: boolean; 'aria-controls'?: string; 'aria-haspopup'?: 'dialog'|'menu'|'listbox'; 'aria-busy'?:boolean; 'aria-invalid'?:boolean; role?:'combobox'; 'aria-required'?:boolean; 'data-bt-motion-input'?: 'pointer'|'keyboard'|'none';
  onClick?: MouseEventHandler<HTMLButtonElement>; onKeyDown?: KeyboardEventHandler<HTMLButtonElement>;
  onPointerDown?: PointerEventHandler<HTMLButtonElement>; onPointerEnter?: PointerEventHandler<HTMLButtonElement>; onFocus?: FocusEventHandler<HTMLButtonElement>;
};

/**
 * Semantic states change paint, never the label's box or its hit target.
 * `raised` draws a surface layer over a darker base layer, lifted and dropped on press; the tone follows
 * the variant: default is primary, outline and ghost are neutral, destructive stays destructive.
 * `reason` says why the button is disabled; it sits start-aligned under the button and describes it.
 */
export function Button({children, className, variant = 'default', size = 'default', raised = false, reason, disabled, busy, success, id, type = 'button', name, value, form, ref, 'aria-label': label, 'aria-describedby': description, 'aria-expanded': expanded, 'aria-controls': controls, 'aria-haspopup': hasPopup, 'aria-busy': ariaBusy, 'aria-invalid': invalid, role, 'aria-required': ariaRequired, 'data-bt-motion-input': motionInput = 'none', onClick, onKeyDown, onPointerDown, onPointerEnter, onFocus}: ActionProps & {type?: 'button' | 'submit' | 'reset'; name?: string; value?: string; form?: string; ref?: Ref<HTMLButtonElement>; reason?: ReactNode}) {
  const generated = useId();
  const reasonId = `${id ?? generated}-reason`;
  const explained = reason !== undefined && reason !== null && reason !== false && reason !== '' && disabled === true;
  const describedBy = [description, explained ? reasonId : undefined].filter(Boolean).join(' ') || undefined;
  const button = <button ref={ref} id={id} type={type} name={name} value={value} form={form}
    disabled={disabled || busy} aria-busy={ariaBusy ?? (busy || undefined)} aria-invalid={invalid} aria-label={label} aria-describedby={describedBy} aria-expanded={expanded} aria-controls={controls} aria-haspopup={hasPopup} role={role} aria-required={ariaRequired}
    data-variant={variant} data-size={size} data-busy={busy ? '' : undefined} data-success={success ? '' : undefined} data-bt-motion-input={motionInput}
    className={cn(raised ? 'bt-button bt-raised' : 'bt-button bt-pressable', className)} data-raised={raised ? '' : undefined} onClick={onClick} onPointerEnter={onPointerEnter}
    onPointerDown={event => {markMotionInput(event.currentTarget, 'pointer'); onPointerDown?.(event);}}
    onKeyDown={event => {markMotionInput(event.currentTarget, 'keyboard'); onKeyDown?.(event);}}
    onFocus={event => {if (event.currentTarget.matches(':focus-visible')) markMotionInput(event.currentTarget, 'keyboard'); onFocus?.(event);}}>
    <span className="bt-button-label">{children}</span><span className="bt-button-progress" aria-hidden="true" /><span className="bt-button-result" aria-hidden="true">{success ? '✓' : null}</span>
  </button>;
  if (reason === undefined) return button;
  return <span className="bt-button-reasoned">{button}{explained ? <span id={reasonId} className="bt-button-reason">{reason}</span> : null}</span>;
}

export function ButtonLink({href, children, className, variant = 'default', size = 'default', raised = false, disabled = false, prefetch, target, rel, onClick, 'aria-current': current, 'aria-label': label}: {href:string; children:ReactNode; className?:string; variant?:ButtonVariant; size?:ButtonSize; raised?:boolean; disabled?:boolean; prefetch?:boolean; target?:'_blank'; rel?:string; onClick?:MouseEventHandler<HTMLAnchorElement>; 'aria-current'?:'page'|'location'; 'aria-label'?:string}) {
  return <Link href={href} prefetch={disabled ? false : prefetch} target={target} rel={rel} aria-current={current} aria-label={label} aria-disabled={disabled || undefined} tabIndex={disabled ? -1 : undefined}
    data-variant={variant} data-size={size} className={cn(raised ? 'bt-button bt-raised' : 'bt-button bt-pressable', className)} data-raised={raised ? '' : undefined}
    onClick={event => {if (disabled) event.preventDefault(); else onClick?.(event);}}
    onPointerDown={event => markMotionInput(event.currentTarget, 'pointer')}
    onKeyDown={event => {markMotionInput(event.currentTarget, 'keyboard'); if (disabled && ['Enter',' '].includes(event.key)) event.preventDefault();}}>
    <span className="bt-button-label">{children}</span>
  </Link>;
}

export function buttonVariants() { return 'bt-button bt-pressable'; }
