'use client';

import { createContext, useContext, useSyncExternalStore, type ComponentProps, type KeyboardEvent, type KeyboardEventHandler, type PointerEvent, type ReactNode, type Ref } from 'react';
import * as Sheet from '@radix-ui/react-dialog';
import * as Primitive from '@radix-ui/react-popover';
import { cn } from '../utils';
import { markMotionInput } from '../motion-tokens';
import { ScrollRegion } from './layout';
import { SurfaceCloseX, SurfaceFrame } from './dialog';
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
export function PopoverTrigger({children,asChild = false,...props}:PopoverTriggerProps & {asChild?:boolean}) {
  const state = useSurface();
  if (asChild) return <PopoverBareTrigger asChild id={props.id ?? state.triggerId} aria-controls={props.controls ?? state.contentId}>{children}</PopoverBareTrigger>;
  return <Primitive.Trigger {...popoverTriggerAttributes(props,state)}>{children}</Primitive.Trigger>;
}
/** A trigger with no look of its own, for a caller's own child: it only records
 * whether a pointer or a key opened the pop-up. */
export function PopoverBareTrigger({onPointerDown,onKeyDown,...props}: ComponentProps<typeof Primitive.Trigger>) {
  const state = useSurface();
  return <Primitive.Trigger {...props}
    onPointerDown={event=>{state.mark('pointer');markMotionInput(event.currentTarget,'pointer');onPointerDown?.(event);}}
    onKeyDown={event=>{state.mark('keyboard');markMotionInput(event.currentTarget,'keyboard');onKeyDown?.(event);}}/>;
}
type Native = ComponentProps<typeof Primitive.Content>;
export type PopoverContentProps = {id?:string; label:string; children:ReactNode; className?:string; align?:'start'|'center'|'end'; side?:'top'|'right'|'bottom'|'left'; onOpenAutoFocus?:Native['onOpenAutoFocus']; onCloseAutoFocus?:Native['onCloseAutoFocus']; onPointerDownOutside?:Native['onPointerDownOutside']; onInteractOutside?:Native['onInteractOutside']};
/** The pop-up grows from its trigger: its scale origin is the side it opens from.
 * It holds only the caller's own content; a press outside or Escape closes it. */
export function PopoverContent({id,label,children,className,align = 'end',side,onOpenAutoFocus,onCloseAutoFocus,onPointerDownOutside,onInteractOutside}:PopoverContentProps) {
  const {state,present,attach,gap,focus} = usePopupFrame({onPointerDownOutside,onInteractOutside},onOpenAutoFocus,onCloseAutoFocus), direction = useDirection();
  if (!present) return null;
  return <Primitive.Portal forceMount><Primitive.Content forceMount ref={attach} id={id ?? state.contentId} align={align} side={side} sideOffset={gap} collisionPadding={gap} dir={direction.dir} lang={direction.lang}
    aria-label={label} aria-labelledby={undefined} className={cn('bt-popup bt-popover',className)} data-free="" data-bt-motion-input={state.input} inert={state.open ? undefined : true}
    onOpenAutoFocus={focus.capture} onCloseAutoFocus={focus.restore} onFocusCapture={focus.reveal}
    onPointerDownCapture={()=>state.mark('pointer')} onKeyDownCapture={()=>state.mark('keyboard')}
    onEscapeKeyDown={()=>state.mark('keyboard')}
    onPointerDownOutside={event=>{keepToastPress(event);onPointerDownOutside?.(event);}} onInteractOutside={event=>{keepToastPress(event);onInteractOutside?.(event);}}>{children}</Primitive.Content></Primitive.Portal>;
}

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

export function PopoverSheetTrigger({children,...props}:PopoverTriggerProps) {
  const phone = useContext(OnPhone), attributes = popoverTriggerAttributes(props,useSurface());
  return phone ? <Sheet.Trigger {...attributes}>{children}</Sheet.Trigger> : <Primitive.Trigger {...attributes}>{children}</Primitive.Trigger>;
}

/** On a wide screen the content is a plain pop-up. On a phone the same content
 * rises as a floating sheet with its grip, its title and its close X, and drags
 * down to close. */
export function PopoverSheetContent({closeLabel,...props}:PopoverContentProps & {closeLabel:string}) {
  const phone = useContext(OnPhone), state = useSurface();
  if (!phone) return <PopoverContent {...props}/>;
  const {id,label,children,className,onOpenAutoFocus,onCloseAutoFocus,onPointerDownOutside,onInteractOutside} = props;
  return <SurfaceFrame form="bottom" free id={id ?? state.contentId} describedBy={undefined} className={cn('bt-popover-sheet',className)}
    onOpenAutoFocus={onOpenAutoFocus} onCloseAutoFocus={onCloseAutoFocus} onPointerDownOutside={onPointerDownOutside} onInteractOutside={onInteractOutside}>
    <header className="bt-popup-header"><Sheet.Title className="bt-popup-title">{label}</Sheet.Title><SurfaceCloseX label={closeLabel}/></header>
    <ScrollRegion label={label} className="bt-popup-body">{children}</ScrollRegion>
  </SurfaceFrame>;
}
