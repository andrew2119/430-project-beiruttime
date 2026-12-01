'use client';

import { useId, type ChangeEventHandler, type KeyboardEventHandler, type ReactNode, type Ref } from 'react';
import { Check } from 'lucide-react';
import { cn } from '../utils';

export type FieldProps = {id?:string; label:string; hint?:string; error?:string; disabled?:boolean; required?:boolean; className?:string};
export function Field({id, label, hint, error, className, children, inline = false}: FieldProps & {id:string; children:ReactNode; inline?:boolean}) {
  return <div className={cn('bt-field', className)} data-inline={inline ? '' : undefined}>
    <label htmlFor={id} className="bt-field-label">{label}</label>{children}
    {hint && <p id={`${id}-hint`} className="bt-field-hint">{hint}</p>}
    {error && <p id={`${id}-error`} className="bt-field-error" role="alert">{error}</p>}
  </div>;
}
export function description(id:string, hint?:string, error?:string) {return [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined;}

/** Typed text keeps its own direction: an English note stays left to right on an
 * Arabic page and an Arabic name stays right to left on an English one. */
export type TypedDirection = 'auto'|'ltr'|'rtl';
const TYPED_TEXT = new Set(['text','search','password','email','tel','url']);
/** An empty automatic field reads left to right, even on an Arabic page. The
 * stylesheet gives it the page's side back while its placeholder shows, which
 * needs one to be there. */
function emptyPlaceholder(dir:TypedDirection|undefined, placeholder:string|undefined) {return dir === 'auto' ? placeholder || ' ' : placeholder;}
/** A value typed exactly (a handle, link, email, reference or code) asks the phone keyboard
 * for no capital letter, no autocorrect and no spelling marks. An explicit prop still wins. */
export function identifierKeyboard(identifier:boolean) {return identifier ? {autoCapitalize:'none', autoCorrect:'off', spellCheck:false} as const : {};}
export type InputType = 'text'|'email'|'tel'|'password'|'search'|'url'|'number'|'date'|'datetime-local'|'time';
export type EnterKeyHint = 'enter'|'done'|'go'|'next'|'previous'|'search'|'send';
/** The phone keyboard every typed control asks for: an identifier keyboard for email and link
 * fields unless told otherwise, and the search key on a search field. Shared by the field below
 * and the older root `Input`, so both ask the same. */
export function typedKeyboard(type:string|undefined, identifier?:boolean, enterKeyHint?:EnterKeyHint) {
  return {enterKeyHint: enterKeyHint ?? (type === 'search' ? 'search' as const : undefined), ...identifierKeyboard(identifier ?? (type === 'email' || type === 'url'))};
}
export type InputProps = FieldProps & {
  dir?:TypedDirection; value?:string; defaultValue?:string; onValueChange?:(value:string)=>void; name?:string;
  type?:InputType; inputMode?:'text'|'email'|'tel'|'url'|'numeric'|'decimal'|'search';
  placeholder?:string; autoComplete?:string; readOnly?:boolean; min?:string|number; max?:string|number; step?:string|number; maxLength?:number; ref?:Ref<HTMLInputElement>; onKeyDown?:KeyboardEventHandler<HTMLInputElement>;
  /** A handle, link, email, reference or code: no capital, autocorrect or spelling marks. On by default for email and link fields. */
  identifier?:boolean; enterKeyHint?:EnterKeyHint;
};
export function Input({id: supplied, label, hint, error, disabled, required, className, dir, value, defaultValue, onValueChange, name, type = 'text', inputMode, placeholder, autoComplete, readOnly, min, max, step, maxLength, ref, onKeyDown, identifier, enterKeyHint}: InputProps) {
  const generated = useId(), id = supplied ?? generated;
  const side = dir ?? (TYPED_TEXT.has(type) ? 'auto' : undefined);
  const keys: {enterKeyHint?:EnterKeyHint; autoCapitalize?:string; autoCorrect?:string; spellCheck?:boolean} = typedKeyboard(type, identifier, enterKeyHint);
  return <Field id={id} label={label} hint={hint} error={error} className={className}>
    <input ref={ref} id={id} name={name} type={type} dir={side} value={value} defaultValue={defaultValue} onChange={event => onValueChange?.(event.currentTarget.value)}
      inputMode={inputMode} placeholder={emptyPlaceholder(side, placeholder)} autoComplete={autoComplete} enterKeyHint={keys.enterKeyHint}
      autoCapitalize={keys.autoCapitalize} autoCorrect={keys.autoCorrect} spellCheck={keys.spellCheck}
      disabled={disabled} required={required} readOnly={readOnly} min={min} max={max} step={step} maxLength={maxLength} onKeyDown={onKeyDown}
      aria-invalid={error ? true : undefined} aria-describedby={description(id, hint, error)} className="bt-input" />
  </Field>;
}

export function Textarea({id: supplied, label, hint, error, disabled, required, className, dir = 'auto', value, defaultValue, onValueChange, name, placeholder, readOnly, rows = 3, maxLength}: FieldProps & {dir?:TypedDirection; value?:string; defaultValue?:string; onValueChange?:(value:string)=>void; name?:string; placeholder?:string; readOnly?:boolean; rows?:number; maxLength?:number}) {
  const generated = useId(), id = supplied ?? generated;
  return <Field id={id} label={label} hint={hint} error={error} className={className}>
    <textarea id={id} name={name} dir={dir} value={value} defaultValue={defaultValue} onChange={event => onValueChange?.(event.currentTarget.value)} placeholder={emptyPlaceholder(dir, placeholder)}
      disabled={disabled} required={required} readOnly={readOnly} rows={rows} maxLength={maxLength} aria-invalid={error ? true : undefined} aria-describedby={description(id, hint, error)} className="bt-input bt-textarea" />
  </Field>;
}

export function Label({htmlFor, children}: {htmlFor:string; children:ReactNode}) {return <label htmlFor={htmlFor} className="bt-field-label">{children}</label>;}

type CheckProps = FieldProps & {checked:boolean; onCheckedChange?:(checked:boolean)=>void; name?:string; value?:string};
type CheckKind = 'checkbox'|'radio'|'switch';
/** The one drawn box: the native input covers it invisibly and stays the control, the box fills
 * and the tick settles in when it is chosen. A checkbox and a radio draw the same box and tick;
 * a switch draws its track. `compact` draws only the box, for a row whose own label is the target. */
export type CheckBoxProps = {kind:CheckKind; compact?:boolean; id?:string; name?:string; value?:string; checked?:boolean; defaultChecked?:boolean;
  onChange?:ChangeEventHandler<HTMLInputElement>; disabled?:boolean; required?:boolean; readOnly?:boolean;
  'aria-label'?:string; 'aria-describedby'?:string; 'aria-invalid'?:boolean};
export function CheckBox({kind, compact = false, id, name, value, checked, defaultChecked, onChange, disabled, required, readOnly,
  'aria-label': label, 'aria-describedby': describedBy, 'aria-invalid': invalid}: CheckBoxProps) {
  return <span className="bt-check-control" data-kind={kind} data-compact={compact ? '' : undefined}>
    <input type={kind === 'radio' ? 'radio' : 'checkbox'} role={kind === 'switch' ? 'switch' : undefined} className="bt-check"
      id={id} name={name} value={value} checked={checked} defaultChecked={defaultChecked} onChange={onChange} disabled={disabled} required={required}
      readOnly={readOnly} aria-label={label} aria-describedby={describedBy} aria-invalid={invalid}/>
    <span className="bt-check-drawing" aria-hidden="true">{kind !== 'switch' && <Check className="bt-check-glyph" strokeWidth={3}/>}</span>
  </span>;
}
function CheckField({id: supplied, label, hint, error, disabled, required, className, checked, onCheckedChange, name, value, kind = 'checkbox'}: CheckProps & {kind?:CheckKind}) {
  const generated = useId(), id = supplied ?? generated;
  return <Field id={id} label={label} hint={hint} error={error} className={className} inline>
    <CheckBox kind={kind} id={id} name={name} value={value} checked={checked} onChange={event => onCheckedChange?.(event.currentTarget.checked)}
      disabled={disabled} required={required} aria-invalid={error ? true : undefined} aria-describedby={description(id, hint, error)}/>
  </Field>;
}
export function Checkbox({id, label, hint, error, disabled, required, className, checked, onCheckedChange, name, value}: CheckProps) {return <CheckField id={id} label={label} hint={hint} error={error} disabled={disabled} required={required} className={className} checked={checked} onCheckedChange={onCheckedChange} name={name} value={value}/>;}
export function Radio({id, label, hint, error, disabled, required, className, checked, onCheckedChange, name, value}: CheckProps) {return <CheckField kind="radio" id={id} label={label} hint={hint} error={error} disabled={disabled} required={required} className={className} checked={checked} onCheckedChange={onCheckedChange} name={name} value={value}/>;}
export function Switch({id, label, hint, error, disabled, required, className, checked, onCheckedChange, name, value}: CheckProps) {return <CheckField kind="switch" id={id} label={label} hint={hint} error={error} disabled={disabled} required={required} className={className} checked={checked} onCheckedChange={onCheckedChange} name={name} value={value}/>;}
