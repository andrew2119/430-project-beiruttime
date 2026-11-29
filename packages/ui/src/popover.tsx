'use client';

import type { ComponentProps, ReactNode } from 'react';
import * as Primitive from '@radix-ui/react-popover';
import { useDirection } from '@radix-ui/react-direction';
import { cn } from './utils';
import { keepToastPress, SurfaceProvider, useOwnedOpen, useSurface } from './foundation/surface-context';
import { usePopupFrame } from './foundation/use-popup-frame';
import { PopoverBareTrigger } from './foundation/popover';

function Root({children}: {children?:ReactNode}) {const state = useSurface(); return <Primitive.Root open={state.open} onOpenChange={state.change}>{children}</Primitive.Root>;}
function Popover({open,defaultOpen = false,onOpenChange,children}: {open?:boolean; defaultOpen?:boolean; onOpenChange?:(open:boolean)=>void; children?:ReactNode}) {
  const [shown,change] = useOwnedOpen(open,defaultOpen,onOpenChange);
  return <SurfaceProvider open={shown} onOpenChange={change}><Root>{children}</Root></SurfaceProvider>;
}
const PopoverTrigger = PopoverBareTrigger;

type Native = ComponentProps<typeof Primitive.Content>;
type ContentProps = Pick<Native,'side'|'align'|'onOpenAutoFocus'|'onCloseAutoFocus'|'onPointerDownOutside'|'onInteractOutside'|'aria-label'> & {className?:string; children?:ReactNode};
/** A pop-up that grows from its trigger and holds the caller's own content. */
function PopoverContent({className,children,side,align = 'end','aria-label':label,onOpenAutoFocus,onCloseAutoFocus,onPointerDownOutside,onInteractOutside}:ContentProps) {
  const {state,present,attach,gap,focus} = usePopupFrame({onPointerDownOutside,onInteractOutside},onOpenAutoFocus,onCloseAutoFocus), dir = useDirection();
  if (!present) return null;
  return <Primitive.Portal forceMount><Primitive.Content forceMount ref={attach} side={side} align={align} sideOffset={gap} collisionPadding={gap} dir={dir} lang={dir === 'rtl' ? 'ar' : 'en'}
    aria-label={label} className={cn('bt-popup bt-popover',className)} data-free="" data-bt-motion-input={state.input} inert={state.open ? undefined : true}
    onOpenAutoFocus={focus.capture} onCloseAutoFocus={focus.restore} onFocusCapture={focus.reveal}
    onPointerDownCapture={()=>state.mark('pointer')} onKeyDownCapture={()=>state.mark('keyboard')} onEscapeKeyDown={()=>state.mark('keyboard')}
    onPointerDownOutside={event=>{keepToastPress(event);onPointerDownOutside?.(event);}} onInteractOutside={event=>{keepToastPress(event);onInteractOutside?.(event);}}>{children}</Primitive.Content></Primitive.Portal>;
}

export { Popover, PopoverTrigger, PopoverContent };
