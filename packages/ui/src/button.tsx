"use client";

import type { FocusEventHandler, KeyboardEventHandler, MouseEventHandler, PointerEventHandler, ReactNode, Ref } from "react";
import { buttonVariants } from './button-variants';
import { cn } from "./utils";

/**
 * The older button, now an adapter over the foundation's raised look, drawn by the same rules.
 * Every action is raised unless it asks for `raised={false}`: `default` maps to the primary tone,
 * `outline` and `ghost` to the neutral tone and `destructive` stays destructive; the icon size is a
 * neutral square. A flat button keeps its older class names. `chonk` is the old name of the raised
 * look and the page batches remove it. The type stays the browser's own unless the caller sets it.
 */
type ButtonProps = {
  children?: ReactNode; className?: string;
  variant?: 'default' | 'outline' | 'ghost' | 'destructive'; size?: 'default' | 'sm' | 'icon';
  raised?: boolean; chonk?: boolean;
  type?: 'button' | 'submit' | 'reset'; disabled?: boolean; id?: string; role?: 'combobox'; ref?: Ref<HTMLButtonElement>;
  'aria-label'?: string; 'aria-describedby'?: string; 'aria-controls'?: string; 'aria-expanded'?: boolean; 'aria-haspopup'?: 'dialog' | 'menu' | 'listbox';
  'aria-busy'?: boolean; 'aria-pressed'?: boolean; 'aria-invalid'?: boolean; 'aria-required'?: boolean; 'data-hx-tip'?: string;
  onClick?: MouseEventHandler<HTMLButtonElement>; onKeyDown?: KeyboardEventHandler<HTMLButtonElement>; onFocus?: FocusEventHandler<HTMLButtonElement>;
  onPointerDown?: PointerEventHandler<HTMLButtonElement>; onPointerEnter?: PointerEventHandler<HTMLButtonElement>;
};

function Button({ children, className, variant, size, raised, chonk, type, disabled, id, role, ref, 'aria-label': label, 'aria-describedby': description, 'aria-controls': controls, 'aria-expanded': expanded, 'aria-haspopup': hasPopup, 'aria-busy': busy, 'aria-pressed': pressed, 'aria-invalid': invalid, 'aria-required': required, 'data-hx-tip': tip, onClick, onKeyDown, onFocus, onPointerDown, onPointerEnter }: ButtonProps) {
  variant ??= className?.includes('button-secondary') ? 'outline' : className?.includes('icon-button') ? 'ghost' : 'default';
  size ??= className?.includes('icon-button') ? 'icon' : 'default';
  const lifted = raised !== false || chonk === true;
  return (
    <button ref={ref} type={type} disabled={disabled} id={id} role={role} className={cn(
        lifted ? 'bt-button bt-raised' : 'ui-btn',
        !lifted && (variant === 'outline' ? 'ui-btn-outline' : variant === 'ghost' ? 'ui-btn-ghost' : variant === 'destructive' ? 'ui-btn-destructive' : 'ui-btn-default'),
        !lifted && (size === 'sm' ? 'ui-btn-sm' : size === 'icon' ? 'ui-btn-icon' : 'ui-btn-md'),
        className)}
      data-raised={lifted ? '' : undefined} data-variant={lifted ? (size === 'icon' && variant !== 'destructive' ? 'outline' : variant) : undefined} data-size={lifted ? size : undefined}
      aria-label={label} aria-describedby={description} aria-controls={controls} aria-expanded={expanded} aria-haspopup={hasPopup} aria-busy={busy} aria-pressed={pressed} aria-invalid={invalid} aria-required={required} data-hx-tip={tip}
      onClick={onClick} onKeyDown={onKeyDown} onFocus={onFocus} onPointerDown={onPointerDown} onPointerEnter={onPointerEnter}>
      {lifted ? <span className="bt-button-label">{children}</span> : children}
    </button>
  );
}

export { Button, buttonVariants };
