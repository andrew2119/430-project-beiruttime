'use client';

import type { ComponentProps, ReactNode } from 'react';
import * as Primitive from '@radix-ui/react-dialog';
import { Dialog as Window, DialogTitle as WindowTitle, SurfaceFrame, type SheetForm } from './foundation/dialog';
import { useOwnedOpen } from './foundation/surface-context';
import { DialogTrigger } from './dialog';

export function Sheet({open,defaultOpen = false,onOpenChange,children}: {open?:boolean; defaultOpen?:boolean; onOpenChange?:(open:boolean)=>void; children?:ReactNode}) {
  const [shown,change] = useOwnedOpen(open,defaultOpen,onOpenChange);
  return <Window open={shown} onOpenChange={change}>{children}</Window>;
}
export const SheetTrigger = DialogTrigger;
export const SheetClose = Primitive.Close;
export function SheetTitle({className,children}: {className?:string; children?:ReactNode}) {return <WindowTitle className={className}>{children}</WindowTitle>;}

type Native = ComponentProps<typeof Primitive.Content>;
/** A sheet over the same 40% black scrim as every window. It rises from the
 * bottom on a phone and slides in from the end edge on a wider screen, and the
 * caller draws its own title and close control. */
export function SheetContent({className,children,form = 'responsive',onOpenAutoFocus,onCloseAutoFocus,onPointerDownOutside,onInteractOutside,onEscapeKeyDown}: Pick<Native,'onOpenAutoFocus'|'onCloseAutoFocus'|'onPointerDownOutside'|'onInteractOutside'|'onEscapeKeyDown'> & {className?:string; children?:ReactNode; form?:SheetForm}) {
  return <SurfaceFrame free form={form} className={className} describedBy={undefined}
    onOpenAutoFocus={onOpenAutoFocus} onCloseAutoFocus={onCloseAutoFocus} onPointerDownOutside={onPointerDownOutside} onInteractOutside={onInteractOutside} onEscapeKeyDown={onEscapeKeyDown}>{children}</SurfaceFrame>;
}
