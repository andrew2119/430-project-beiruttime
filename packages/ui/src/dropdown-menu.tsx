'use client';

import type { ComponentProps, ReactNode } from 'react';
import * as Primitive from '@radix-ui/react-dropdown-menu';
import { useDirection } from '@radix-ui/react-direction';
import { Check } from 'lucide-react';
import { cn } from './utils';
import { keepToastPress, SurfaceProvider, useOwnedOpen, useSurface } from './foundation/surface-context';
import { usePopupFrame } from './foundation/use-popup-frame';
import { DropdownMenuBareTrigger } from './foundation/dropdown-menu';

function Root({children}: {children?:ReactNode}) {const state = useSurface(), dir = useDirection(); return <Primitive.Root modal={false} dir={dir} open={state.open} onOpenChange={state.change}>{children}</Primitive.Root>;}
function DropdownMenu({open,defaultOpen = false,onOpenChange,children}: {open?:boolean; defaultOpen?:boolean; onOpenChange?:(open:boolean)=>void; children?:ReactNode}) {
  const [shown,change] = useOwnedOpen(open,defaultOpen,onOpenChange);
  return <SurfaceProvider open={shown} onOpenChange={change}><Root>{children}</Root></SurfaceProvider>;
}
const DropdownMenuTrigger = DropdownMenuBareTrigger;

type Native = ComponentProps<typeof Primitive.Content>;
type ContentProps = Pick<Native,'side'|'align'|'onCloseAutoFocus'|'onPointerDownOutside'|'onInteractOutside'|'aria-label'> & {className?:string; children?:ReactNode};
/** A menu that grows from its trigger and is at least as wide as it. */
function DropdownMenuContent({className,children,side,align,'aria-label':label,onCloseAutoFocus,onPointerDownOutside,onInteractOutside}:ContentProps) {
  const {state,present,attach,gap,focus} = usePopupFrame({onPointerDownOutside,onInteractOutside},undefined,onCloseAutoFocus), dir = useDirection();
  if (!present) return null;
  return <Primitive.Portal forceMount><Primitive.Content forceMount ref={attach} side={side} align={align} sideOffset={gap} collisionPadding={gap} lang={dir === 'rtl' ? 'ar' : 'en'}
    aria-label={label} className={cn('bt-popup bt-menu',className)} data-fit="" data-bt-motion-input={state.input} inert={state.open ? undefined : true}
    onCloseAutoFocus={focus.restore} onFocusCapture={focus.reveal} onEscapeKeyDown={()=>state.mark('keyboard')}
    onPointerDownCapture={()=>state.mark('pointer')} onKeyDownCapture={()=>state.mark('keyboard')}
    onPointerDownOutside={event=>{keepToastPress(event);onPointerDownOutside?.(event);}} onInteractOutside={event=>{keepToastPress(event);onInteractOutside?.(event);}}>{children}</Primitive.Content></Primitive.Portal>;
}
function DropdownMenuItem({className,...props}: ComponentProps<typeof Primitive.Item>) {return <Primitive.Item className={cn('bt-menu-item',className)} {...props}/>;}
const DropdownMenuRadioGroup = Primitive.RadioGroup;
function DropdownMenuRadioItem({className,children,...props}: ComponentProps<typeof Primitive.RadioItem>) {
  return <Primitive.RadioItem className={cn('bt-menu-item bt-menu-radio',className)} {...props}>
    <span className="bt-menu-check" aria-hidden="true"><Primitive.ItemIndicator><Check/></Primitive.ItemIndicator></span><span className="bt-menu-label-copy">{children}</span>
  </Primitive.RadioItem>;
}
function DropdownMenuSeparator({className,...props}: ComponentProps<typeof Primitive.Separator>) {return <Primitive.Separator className={cn('bt-menu-separator',className)} {...props}/>;}
function DropdownMenuLabel({className,...props}: ComponentProps<typeof Primitive.Label>) {return <Primitive.Label className={cn('bt-menu-label',className)} {...props}/>;}

export { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuLabel };
