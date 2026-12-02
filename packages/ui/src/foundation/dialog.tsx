'use client';

import { useCallback, useEffect, useId, useRef, type ComponentProps, type ReactNode } from 'react';
import * as Primitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { cn } from '../utils';
import { markMotionInput } from '../motion-tokens';
import { Button } from './button';
import { ScrollRegion } from './layout';
import { useSurfacePresence } from './presence';
import { keepToastPress, SurfaceProvider, useSurface } from './surface-context';
import { useSurfaceGesture } from './use-surface-gesture';
import { useSurfaceFocus } from './surface-focus';
import { useDirection } from './direction';
import { useSurfaceScroll } from './surface-scroll';

/** A window with its own address over the page under it. Opening writes one
 * history entry carrying this document's mark, so Back closes the window and
 * the page underneath never remounts. A shared link or a reload starts a new
 * document, so its entry is replaced by the page's address on close instead. */
const WINDOW_ENTRY = 'btWindow';
let documentMark:string|undefined;
const ownMark = () => documentMark ??= Math.random().toString(36).slice(2);
const openedHere = () => (history.state as Record<string,unknown>|null)?.[WINDOW_ENTRY] === ownMark();
export type WindowAddress = {href:string; page:string};
export function isWindowEntry(state:unknown = history.state):boolean {return !!state && typeof state === 'object' && WINDOW_ENTRY in state;}
export function openWindowAddress(href:string) {
  const state = {[WINDOW_ENTRY]:ownMark()};
  if (openedHere()) history.replaceState(state,'',href);else history.pushState(state,'',href);
}
export function closeWindowAddress(page:string) {
  if (openedHere()) history.back();else history.replaceState(null,'',page);
}
const showing = (href:string) => new URL(href,location.href).href === location.href;

type RootProps = {open:boolean; onOpenChange:(open:boolean)=>void; children:ReactNode; address?:WindowAddress};
function DialogRoot({children}: {children:ReactNode}) {const state = useSurface(); return <Primitive.Root open={state.open} onOpenChange={state.change}>{children}</Primitive.Root>;}
export function Dialog({open,onOpenChange,address,children}:RootProps) {
  const href = address?.href, page = address?.page, fromHistory = useRef(false);
  const change = useCallback((next:boolean)=>{
    if (!next && page !== undefined && !fromHistory.current) closeWindowAddress(page);
    fromHistory.current = false;onOpenChange(next);
  },[page,onOpenChange]);
  useEffect(()=>{
    if (!open || href === undefined) return;
    if (!showing(href)) openWindowAddress(href);
    const back = () => {if (isWindowEntry()) return;fromHistory.current = true;change(false);};
    window.addEventListener('popstate',back);return ()=>window.removeEventListener('popstate',back);
  },[open,href,change]);
  return <SurfaceProvider open={open} onOpenChange={change}><DialogRoot>{children}</DialogRoot></SurfaceProvider>;
}
/** The window's trigger. With asChild it hands its open wiring to the caller's own Button,
 * so a caller can raise it or size it like any other action. */
export function DialogTrigger({children, label, asChild = false}: {children:ReactNode; label?:string; asChild?:boolean}) {
  const state = useSurface();
  if (asChild) return <Primitive.Trigger asChild aria-controls={state.contentId}
    onPointerDown={event=>{state.mark('pointer'); markMotionInput(event.currentTarget,'pointer');}}
    onKeyDown={event=>{state.mark('keyboard'); markMotionInput(event.currentTarget,'keyboard');}}>{children}</Primitive.Trigger>;
  return <Primitive.Trigger type="button" aria-label={label} aria-controls={state.contentId} className="bt-button bt-pressable" data-variant="outline"
    onPointerDown={event=>{state.mark('pointer'); markMotionInput(event.currentTarget,'pointer');}}
    onKeyDown={event=>{state.mark('keyboard'); markMotionInput(event.currentTarget,'keyboard');}}>{children}</Primitive.Trigger>;
}
export function DialogClose({children, label, asChild = false}: {children:ReactNode; label?:string; asChild?:boolean}) {
  const state = useSurface();
  if (asChild) return <Primitive.Close asChild
    onPointerDown={event=>{state.mark('pointer'); markMotionInput(event.currentTarget,'pointer');}}
    onKeyDown={event=>{state.mark('keyboard'); markMotionInput(event.currentTarget,'keyboard');}}>{children}</Primitive.Close>;
  return <Primitive.Close type="button" aria-label={label} className="bt-button bt-pressable" data-variant="outline"
    onPointerDown={event=>{state.mark('pointer'); markMotionInput(event.currentTarget,'pointer');}}
    onKeyDown={event=>{state.mark('keyboard'); markMotionInput(event.currentTarget,'keyboard');}}>{children}</Primitive.Close>;
}
export function DialogTitle({children,className}: {children:ReactNode; className?:string}) {return <Primitive.Title className={cn('bt-heading bt-surface-title',className)}>{children}</Primitive.Title>;}
export function DialogDescription({children,className}: {children:ReactNode; className?:string}) {return <Primitive.Description className={cn('bt-surface-description',className)}>{children}</Primitive.Description>;}
/** The row of answers at the foot of a window, primary last. */
/** The header row of a window or sheet: the heading on one side, the close on the other. */
export function SurfaceHeader({children}: {children:ReactNode}) {return <header className="bt-surface-header">{children}</header>;}
/** The title and its description, stacked, inside a SurfaceHeader. */
export function SurfaceHeading({children}: {children:ReactNode}) {return <div className="bt-surface-heading">{children}</div>;}
export function DialogActions({children}: {children:ReactNode}) {return <div className="bt-surface-actions">{children}</div>;}

type NativeContent = ComponentProps<typeof Primitive.Content>;
/** The window scale: a yes-or-no question, a short form, reading, and wide work. */
export type WindowSize = 'confirm'|'form'|'read'|'wide';
export type SurfaceGuards = {onOpenAutoFocus?:NativeContent['onOpenAutoFocus']; onCloseAutoFocus?:NativeContent['onCloseAutoFocus']; onPointerDownOutside?:NativeContent['onPointerDownOutside']; onInteractOutside?:NativeContent['onInteractOutside']; onEscapeKeyDown?:NativeContent['onEscapeKeyDown']};
export type SurfaceContentProps = SurfaceGuards & {title:string; description?:string; closeLabel:string; children:ReactNode; size?:WindowSize; className?:string; role?:'dialog'|'alertdialog'};
export type SheetForm = 'bottom'|'start'|'end'|'responsive'|'phone';
type FrameProps = SurfaceGuards & {children:ReactNode; form?:SheetForm; size?:WindowSize; className?:string; role?:'dialog'|'alertdialog'; describedBy:string|undefined; free?:boolean; id?:string};

/** Every modal form shares presence, focus, outside guards and touch ownership. */
export function SurfaceFrame({children,form,size = 'read',className,role,describedBy,free,id,onOpenAutoFocus,onCloseAutoFocus,onPointerDownOutside,onInteractOutside,onEscapeKeyDown}:FrameProps) {
  const state = useSurface(), panel = useRef<HTMLDivElement|null>(null), shade = useRef<HTMLDivElement|null>(null);
  const focus = useSurfaceFocus(panel,onOpenAutoFocus,onCloseAutoFocus);
  useSurfaceScroll(state.open);
  const present = useSurfacePresence(state.open,state.input,panel,state.skipExit);
  const direction = useDirection();
  const attach = useSurfaceGesture(panel,shade,{onPointerDownOutside,onInteractOutside});
  if (!present) return null;
  const motion = form === 'bottom' ? 'bt-sheet-bottom' : form === 'start' ? 'bt-sheet-start' : form === 'end' ? 'bt-sheet-end' : form === 'responsive' ? 'bt-sheet-responsive' : form === 'phone' ? 'bt-window bt-sheet-phone' : 'bt-window';
  return <Primitive.Portal forceMount><div className="bt-surface-stage" data-form={form} dir={direction.dir} lang={direction.lang}>
    <div ref={shade} aria-hidden="true" inert={state.open ? undefined : true} data-state={state.open ? 'open' : 'closed'} className="bt-shade bt-surface-shade" data-bt-motion-input={state.input}/>
    <Primitive.Content forceMount ref={attach} role={role ?? 'dialog'} id={id ?? state.contentId} className={cn('bt-surface-panel',motion,className)} data-form={form} data-size={size} data-free={free ? '' : undefined} data-dismiss-side={!form || form === 'bottom' || form === 'phone' ? 'down' : undefined}
      data-bt-motion-input={state.input} aria-describedby={describedBy} inert={state.open ? undefined : true}
      onPointerDownCapture={()=>state.mark('pointer')} onKeyDownCapture={()=>state.mark('keyboard')}
      onOpenAutoFocus={focus.capture} onCloseAutoFocus={focus.restore} onFocusCapture={focus.reveal}
      onPointerDownOutside={event=>{keepToastPress(event); onPointerDownOutside?.(event);}}
      onInteractOutside={event=>{keepToastPress(event); onInteractOutside?.(event);}}
      onEscapeKeyDown={event=>{state.mark('keyboard'); onEscapeKeyDown?.(event);}}>
      {form && form !== 'start' && form !== 'end' && <span className="bt-sheet-handle" data-bt-drag-handle="" aria-hidden="true"/>}
      {children}
    </Primitive.Content>
  </div></Primitive.Portal>;
}
/** The pop-up close X: flat, at the window's top end corner. */
export function SurfaceCloseX({label,className}: {label:string; className?:string}) {
  return <Primitive.Close asChild><Button variant="ghost" size="icon" aria-label={label} className={className}><X aria-hidden="true"/></Button></Primitive.Close>;
}

export function SurfaceContent({title,description,closeLabel,children,form,size,className,role,onOpenAutoFocus,onCloseAutoFocus,onPointerDownOutside,onInteractOutside,onEscapeKeyDown}: SurfaceContentProps & {form?:SheetForm}) {
  const descriptionId = useId();
  return <SurfaceFrame size={size} className={className} role={role} onOpenAutoFocus={onOpenAutoFocus} onCloseAutoFocus={onCloseAutoFocus} onPointerDownOutside={onPointerDownOutside} onInteractOutside={onInteractOutside} onEscapeKeyDown={onEscapeKeyDown} form={form} describedBy={description ? descriptionId : undefined}>
    <SurfaceHeader><SurfaceHeading><DialogTitle>{title}</DialogTitle>{description && <Primitive.Description id={descriptionId} className="bt-surface-description">{description}</Primitive.Description>}</SurfaceHeading>
      <SurfaceCloseX label={closeLabel}/>
    </SurfaceHeader>
    <ScrollRegion label={title} className="bt-surface-body">{children}</ScrollRegion>
  </SurfaceFrame>;
}
export function DialogContent({title,description,closeLabel,children,size,className,role,onOpenAutoFocus,onCloseAutoFocus,onPointerDownOutside,onInteractOutside,onEscapeKeyDown}:SurfaceContentProps) {return <SurfaceContent title={title} description={description} closeLabel={closeLabel} size={size} className={className} role={role} onOpenAutoFocus={onOpenAutoFocus} onCloseAutoFocus={onCloseAutoFocus} onPointerDownOutside={onPointerDownOutside} onInteractOutside={onInteractOutside} onEscapeKeyDown={onEscapeKeyDown}>{children}</SurfaceContent>;}
