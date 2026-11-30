'use client';

import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react';
import * as Sheet from '@radix-ui/react-dialog';
import * as Primitive from '@radix-ui/react-popover';
import { cn } from '../utils';
import { ScrollRegion } from './layout';
import { SurfaceCloseX, SurfaceFrame } from './dialog';
import { Popover, PopoverContent, usePopoverTriggerPress, type PopoverContentProps, type PopoverTriggerProps } from './popover';
import { SurfaceProvider, useSurface, type SurfaceInput } from './surface-context';

/** At 640px and under the pop-up rises as a bottom sheet instead. */
export const POPOVER_SHEET_PHONE = '(max-width: 640px)';
function watchPhone(change:()=>void) {
  const query = window.matchMedia(POPOVER_SHEET_PHONE);
  query.addEventListener('change',change);
  return ()=>query.removeEventListener('change',change);
}
const readPhone = () => window.matchMedia(POPOVER_SHEET_PHONE).matches;
const serverPhone = () => false;
export function usePopoverSheetOnPhone():boolean {return useSyncExternalStore(watchPhone,readPhone,serverPhone);}

const OnPhone = createContext(false);
function SheetRoot({children}: {children:ReactNode}) {const state = useSurface(); return <Sheet.Root open={state.open} onOpenChange={state.change}>{children}</Sheet.Root>;}

/** A pop-up beside its trigger on a wide screen, and a bottom sheet on a phone.
 * The parts keep one open state, so turning the phone keeps the answer open. */
export function PopoverSheet({open,onOpenChange,children,initialInput}: {open:boolean; onOpenChange:(open:boolean)=>void; children:ReactNode; initialInput?:SurfaceInput}) {
  const phone = usePopoverSheetOnPhone();
  if (!phone) return <OnPhone value={false}><Popover open={open} onOpenChange={onOpenChange} initialInput={initialInput}>{children}</Popover></OnPhone>;
  return <OnPhone value={true}><SurfaceProvider open={open} onOpenChange={onOpenChange} initialInput={initialInput}><SheetRoot>{children}</SheetRoot></SurfaceProvider></OnPhone>;
}

export function PopoverSheetTrigger({children,label,disabled,ref,id,className,role,required,invalid,describedBy,controls,onKeyDown}:PopoverTriggerProps) {
  const phone = useContext(OnPhone), {state,press,key} = usePopoverTriggerPress(onKeyDown);
  return phone ? <Sheet.Trigger ref={ref} id={id ?? state.triggerId} type="button" disabled={disabled} aria-label={label} role={role} aria-required={required} aria-invalid={invalid} aria-describedby={describedBy} aria-controls={controls ?? state.contentId} className={cn('bt-button bt-pressable',className)} data-variant="outline" onPointerDown={press} onKeyDown={key}>{children}</Sheet.Trigger> : <Primitive.Trigger ref={ref} id={id ?? state.triggerId} type="button" disabled={disabled} aria-label={label} role={role} aria-required={required} aria-invalid={invalid} aria-describedby={describedBy} aria-controls={controls ?? state.contentId} className={cn('bt-button bt-pressable',className)} data-variant="outline" onPointerDown={press} onKeyDown={key}>{children}</Primitive.Trigger>;
}

/** On a phone the same content rises as a floating sheet with its grip, its
 * title and its close X, and drags down to close. */
export function PopoverSheetContent({id,label,closeLabel,children,className,align,side,onOpenAutoFocus,onCloseAutoFocus,onPointerDownOutside,onInteractOutside}:PopoverContentProps) {
  const phone = useContext(OnPhone), state = useSurface();
  if (!phone) return <PopoverContent id={id} label={label} closeLabel={closeLabel} className={className} align={align} side={side} onOpenAutoFocus={onOpenAutoFocus} onCloseAutoFocus={onCloseAutoFocus} onPointerDownOutside={onPointerDownOutside} onInteractOutside={onInteractOutside}>{children}</PopoverContent>;
  return <SurfaceFrame form="bottom" free id={id ?? state.contentId} describedBy={undefined} className={cn('bt-popover-sheet',className)}
    onOpenAutoFocus={onOpenAutoFocus} onCloseAutoFocus={onCloseAutoFocus} onPointerDownOutside={onPointerDownOutside} onInteractOutside={onInteractOutside}>
    <header className="bt-popup-header"><Sheet.Title className="bt-popup-title">{label}</Sheet.Title><SurfaceCloseX label={closeLabel}/></header>
    <ScrollRegion label={label} className="bt-popup-body">{children}</ScrollRegion>
  </SurfaceFrame>;
}
