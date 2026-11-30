'use client';

import { useEffect, useRef, useState, type RefObject } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { attachToastReach } from './toast-reach';
const stay = (event:Event) => event.preventDefault();

/** A temporary nonmodal focus scope pauses the modal scope underneath. It uses
 * the public modal primitive, without importing a private focus implementation.
 * Focus moves into the stack only once the scope is registered. */
export function ToastAccess({regionRef,label}: {regionRef:RefObject<HTMLElement|null>;label:string}) {
  const [reaching,setReaching] = useState(false), reachRef = useRef<ReturnType<typeof attachToastReach>|undefined>(undefined);
  useEffect(()=>{
    const reach = attachToastReach(()=>regionRef.current,setReaching);reachRef.current = reach;
    return ()=>{reach.dispose();if (reachRef.current === reach) reachRef.current = undefined;};
  },[regionRef]);
  if (!reaching) return null;
  // The scope asks to place focus only once it has joined the focus stack and
  // paused the modal scope, so that is when the shortcut is handed on.
  return <Dialog.Root open modal={false}><Dialog.Content forceMount hidden aria-describedby={undefined} onOpenAutoFocus={event=>{event.preventDefault();reachRef.current?.enter();}} onCloseAutoFocus={stay} onInteractOutside={stay} onEscapeKeyDown={stay}><Dialog.Title>{label}</Dialog.Title></Dialog.Content></Dialog.Root>;
}
