'use client';

import type { ComponentProps, KeyboardEvent, KeyboardEventHandler, PointerEvent, PointerEventHandler, ReactNode, Ref } from 'react';
import * as Primitive from '@radix-ui/react-popover';
import { X } from 'lucide-react';
import { cn } from '../utils';
import { markMotionInput } from '../motion-tokens';
import { Button } from './button';
import { ScrollRegion } from './layout';
import { useDirection } from './direction';
import { keepToastPress, SurfaceProvider, useSurface, type SurfaceInput } from './surface-context';
import { usePopupFrame } from './use-popup-frame';

function Root({children}: {children:ReactNode}) {const state = useSurface(); return <Primitive.Root open={state.open} onOpenChange={state.change}>{children}</Primitive.Root>;}
export function Popover({open,onOpenChange,children,initialInput}: {open:boolean; onOpenChange:(open:boolean)=>void; children:ReactNode; initialInput?:SurfaceInput}) {return <SurfaceProvider open={open} onOpenChange={onOpenChange} initialInput={initialInput}><Root>{children}</Root></SurfaceProvider>;}
export type PopoverTriggerProps = {children:ReactNode; label?:string; disabled?:boolean; ref?:Ref<HTMLButtonElement>; id?:string; className?:string; role?:'combobox'; required?:boolean; invalid?:boolean; describedBy?:string; controls?:string; onKeyDown?:KeyboardEventHandler<HTMLButtonElement>};
type TriggerSurface = Pick<ReturnType<typeof useSurface>,'triggerId'|'contentId'|'mark'>;
/** The trigger's own button attributes, shared by every form the pop-up takes. */
export function popoverTriggerAttributes({label,disabled,ref,id,className,role,required,invalid,describedBy,controls,onKeyDown}:Omit<PopoverTriggerProps,'children'>,state:TriggerSurface) {
  return {ref,id:id ?? state.triggerId,type:'button' as const,disabled,'aria-label':label,role,'aria-required':required,'aria-invalid':invalid,'aria-describedby':describedBy,'aria-controls':controls ?? state.contentId,className:cn('bt-button bt-pressable',className),'data-variant':'outline',
    onPointerDown:(event:PointerEvent<HTMLButtonElement>)=>{state.mark('pointer');markMotionInput(event.currentTarget,'pointer');},
    onKeyDown:(event:KeyboardEvent<HTMLButtonElement>)=>{state.mark('keyboard');markMotionInput(event.currentTarget,'keyboard');onKeyDown?.(event);}};
}
export function PopoverTrigger({children,...props}:PopoverTriggerProps) {
  const a = popoverTriggerAttributes(props,useSurface());
  return <Primitive.Trigger ref={a.ref} id={a.id} type={a.type} disabled={a.disabled} aria-label={a['aria-label']} role={a.role} aria-required={a['aria-required']} aria-invalid={a['aria-invalid']} aria-describedby={a['aria-describedby']} aria-controls={a['aria-controls']} className={a.className} data-variant={a['data-variant']} onPointerDown={a.onPointerDown} onKeyDown={a.onKeyDown}>{children}</Primitive.Trigger>;
}
type BareTriggerProps = {asChild?:boolean; children?:ReactNode; disabled?:boolean; className?:string; 'aria-label'?:string; onPointerDown?:PointerEventHandler<HTMLButtonElement>; onKeyDown?:KeyboardEventHandler<HTMLButtonElement>};
/** A trigger with no look of its own, for a caller's own child: it only records
 * whether a pointer or a key opened the pop-up. */
export function PopoverBareTrigger({asChild,children,disabled,className,'aria-label':label,onPointerDown,onKeyDown}: BareTriggerProps) {
  const state = useSurface();
  return <Primitive.Trigger asChild={asChild} disabled={disabled} className={className} aria-label={label}
    onPointerDown={event=>{state.mark('pointer');markMotionInput(event.currentTarget,'pointer');onPointerDown?.(event);}}
    onKeyDown={event=>{state.mark('keyboard');markMotionInput(event.currentTarget,'keyboard');onKeyDown?.(event);}}>{children}</Primitive.Trigger>;
}
type Native = ComponentProps<typeof Primitive.Content>;
export type PopoverContentProps = {id?:string; label:string; closeLabel:string; children:ReactNode; className?:string; align?:'start'|'center'|'end'; side?:'top'|'right'|'bottom'|'left'; onOpenAutoFocus?:Native['onOpenAutoFocus']; onCloseAutoFocus?:Native['onCloseAutoFocus']; onPointerDownOutside?:Native['onPointerDownOutside']; onInteractOutside?:Native['onInteractOutside']};
/** The pop-up grows from its trigger: its scale origin is the side it opens from. */
export function PopoverContent({id,label,closeLabel,children,className,align = 'end',side,onOpenAutoFocus,onCloseAutoFocus,onPointerDownOutside,onInteractOutside}:PopoverContentProps) {
  const {state,present,attach,gap,focus} = usePopupFrame({onPointerDownOutside,onInteractOutside},onOpenAutoFocus,onCloseAutoFocus), direction = useDirection();
  if (!present) return null;
  return <Primitive.Portal forceMount><Primitive.Content forceMount ref={attach} id={id ?? state.contentId} align={align} side={side} sideOffset={gap} collisionPadding={gap} dir={direction.dir} lang={direction.lang}
    aria-label={label} aria-labelledby={undefined} className={cn('bt-popup bt-popover',className)} data-bt-motion-input={state.input} inert={state.open ? undefined : true}
    onOpenAutoFocus={focus.capture} onCloseAutoFocus={focus.restore} onFocusCapture={focus.reveal}
    onPointerDownCapture={()=>state.mark('pointer')} onKeyDownCapture={()=>state.mark('keyboard')}
    onEscapeKeyDown={()=>state.mark('keyboard')}
    onPointerDownOutside={event=>{keepToastPress(event);onPointerDownOutside?.(event);}} onInteractOutside={event=>{keepToastPress(event);onInteractOutside?.(event);}}>
    <header className="bt-popup-header"><h2 className="bt-popup-title">{label}</h2><Primitive.Close asChild><Button variant="ghost" size="icon" aria-label={closeLabel}><X aria-hidden="true"/></Button></Primitive.Close></header>
    <ScrollRegion label={label} className="bt-popup-body">{children}</ScrollRegion>
  </Primitive.Content></Primitive.Portal>;
}
