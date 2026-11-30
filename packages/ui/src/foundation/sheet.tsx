'use client';

import type { ReactNode } from 'react';
import { Dialog, SurfaceContent, type SheetForm, type SurfaceContentProps, type WindowAddress } from './dialog';
export { DialogClose as SheetClose, DialogTitle as SheetTitle, DialogDescription as SheetDescription, DialogTrigger as SheetTrigger } from './dialog';
export function Sheet({open,onOpenChange,address,children}: {open:boolean; onOpenChange:(open:boolean)=>void; address?:WindowAddress; children:ReactNode}) {return <Dialog open={open} onOpenChange={onOpenChange} address={address}>{children}</Dialog>;}
export function SheetContent({form = 'responsive',title,description,closeLabel,children,size,className,role,onOpenAutoFocus,onCloseAutoFocus,onPointerDownOutside,onInteractOutside,onEscapeKeyDown}: SurfaceContentProps & {form?:SheetForm}) {return <SurfaceContent form={form} title={title} description={description} closeLabel={closeLabel} size={size} className={className} role={role} onOpenAutoFocus={onOpenAutoFocus} onCloseAutoFocus={onCloseAutoFocus} onPointerDownOutside={onPointerDownOutside} onInteractOutside={onInteractOutside} onEscapeKeyDown={onEscapeKeyDown}>{children}</SurfaceContent>;}
