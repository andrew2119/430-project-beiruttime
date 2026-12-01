'use client';

import { createContext, useContext, useId, useLayoutEffect, useState, type ComponentProps, type KeyboardEventHandler, type PointerEventHandler, type ReactNode } from 'react';
import * as Primitive from '@radix-ui/react-dialog';
import { cn } from './utils';
import { Button } from './foundation/button';
import { markMotionInput } from './motion-tokens';
import { Dialog as Window, DialogTitle as WindowTitle, SurfaceCloseX, SurfaceFrame, type WindowSize } from './foundation/dialog';
import { useOwnedOpen, useSurface } from './foundation/surface-context';

type RootProps = {open?:boolean; defaultOpen?:boolean; onOpenChange?:(open:boolean)=>void; children?:ReactNode};
function Dialog({open,defaultOpen = false,onOpenChange,children}:RootProps) {
  const [shown,change] = useOwnedOpen(open,defaultOpen,onOpenChange);
  return <Window open={shown} onOpenChange={change}>{children}</Window>;
}

/** Any opener, including one passed through `asChild`, tells the window how it
 * was opened, so a keyboard opening appears without motion. Without `asChild`
 * the opener is the one raised Button. */
type TriggerProps = {asChild?:boolean; children?:ReactNode; disabled?:boolean; className?:string; 'aria-label'?:string; onPointerDown?:PointerEventHandler<HTMLButtonElement>; onKeyDown?:KeyboardEventHandler<HTMLButtonElement>};
function DialogTrigger({onPointerDown,onKeyDown,asChild,children,disabled,className,'aria-label':label}: TriggerProps) {
  const state = useSurface();
  return <Primitive.Trigger asChild disabled={disabled} className={className} aria-label={label} aria-controls={state.contentId}
    onPointerDown={event=>{state.mark('pointer');markMotionInput(event.currentTarget,'pointer');onPointerDown?.(event);}}
    onKeyDown={event=>{state.mark('keyboard');markMotionInput(event.currentTarget,'keyboard');onKeyDown?.(event);}}>
    {asChild ? children : <Button raised>{children}</Button>}
  </Primitive.Trigger>;
}
const DialogClose = Primitive.Close;

/** The description id is offered only while a description is drawn. */
const Described = createContext<{id:string; show:(shown:boolean)=>void}|null>(null);
type Native = ComponentProps<typeof Primitive.Content>;
type ContentProps = Pick<Native,'onOpenAutoFocus'|'onCloseAutoFocus'|'onPointerDownOutside'|'onInteractOutside'|'onEscapeKeyDown'> & {
  className?:string; children?:ReactNode; closeLabel:string; size?:WindowSize; role?:'dialog'|'alertdialog'; 'aria-describedby'?:string;
};

/** A centred window over a 40% black scrim, with its own close X at the top end
 * corner. Forms take the form width unless a size is given. */
function DialogContent({className,children,closeLabel,size = 'form',role,onOpenAutoFocus,onCloseAutoFocus,onPointerDownOutside,onInteractOutside,onEscapeKeyDown,...rest}:ContentProps) {
  const id = useId(), [described,setDescribed] = useState(false);
  const own = 'aria-describedby' in rest;
  const describedBy = own ? rest['aria-describedby'] : described ? id : undefined;
  // The watch photo zoom keeps its screen-wide window until its page draws the shared Dialog.
  const zoom = className?.split(' ').includes('discovery-zoom');
  return <Described value={{id,show:setDescribed}}>
    <SurfaceFrame free size={zoom ? 'wide' : size} role={role} className={zoom ? cn(className,'bt-surface-zoom') : className} describedBy={describedBy}
      onOpenAutoFocus={onOpenAutoFocus} onCloseAutoFocus={onCloseAutoFocus} onPointerDownOutside={onPointerDownOutside} onInteractOutside={onInteractOutside} onEscapeKeyDown={onEscapeKeyDown}>
      {children}
      <SurfaceCloseX label={closeLabel} className="bt-surface-close"/>
    </SurfaceFrame>
  </Described>;
}

function DialogTitle({className,children}: {className?:string; children?:ReactNode}) {return <WindowTitle className={className}>{children}</WindowTitle>;}
function DialogDescription({className,children}: {className?:string; children?:ReactNode}) {
  const described = useContext(Described), show = described?.show;
  useLayoutEffect(()=>{if (!show) return;show(true);return ()=>show(false);},[show]);
  return <Primitive.Description id={described?.id} className={cn('bt-surface-description',className)}>{children}</Primitive.Description>;
}

export { Dialog, DialogTrigger, DialogClose, DialogContent, DialogTitle, DialogDescription };
