'use client';

import type { ReactNode } from 'react';
import { Dialog, SurfaceFrame, type SheetForm, type SurfaceGuards, type WindowAddress } from './dialog';
export { DialogClose as SheetClose, DialogTitle as SheetTitle, DialogDescription as SheetDescription, DialogTrigger as SheetTrigger, SurfaceCloseX as SheetCloseX, SurfaceHeader as SheetHeader, SurfaceHeading as SheetHeading } from './dialog';
export function Sheet({open,onOpenChange,address,children}: {open:boolean; onOpenChange:(open:boolean)=>void; address?:WindowAddress; children:ReactNode}) {return <Dialog open={open} onOpenChange={onOpenChange} address={address}>{children}</Dialog>;}
/** A sheet in one of the four shared forms, over the same shade as every window.
 * It draws only its grip: the caller draws its own SheetTitle, its close and its
 * body, so each sheet lays out its own parts. */
export function SheetContent({form = 'responsive',className,children,onOpenAutoFocus,onCloseAutoFocus,onPointerDownOutside,onInteractOutside,onEscapeKeyDown}: SurfaceGuards & {form?:SheetForm; className?:string; children:ReactNode}) {
  return <SurfaceFrame onOpenAutoFocus={onOpenAutoFocus} onCloseAutoFocus={onCloseAutoFocus} onPointerDownOutside={onPointerDownOutside} onInteractOutside={onInteractOutside} onEscapeKeyDown={onEscapeKeyDown} form={form} className={className} describedBy={undefined}>{children}</SurfaceFrame>;
}
