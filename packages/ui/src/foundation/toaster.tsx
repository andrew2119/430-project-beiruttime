'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import * as Outlet from '@radix-ui/react-dialog';
import { Toaster as Notices } from 'sonner';
import { Check, CircleAlert, Info, TriangleAlert, X } from 'lucide-react';
import { useDirection } from './direction';
import { markMotionInput } from '../motion-tokens';
import { ToastAccess } from './toast-access';
import { reserveToastSpace } from './toast-room';
import { clearToasts, mountToastOutlet } from './toast-store';
export { toast } from './toast-store';

type Theme = 'light'|'dark';
const readTheme = ():Theme => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
const serverTheme = ():Theme => 'light';
function watchTheme(change:()=>void) {
  const watch = new MutationObserver(change);
  watch.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
  return ()=>watch.disconnect();
}
const still = () => ()=>{};
const onClient = () => true, onServer = () => false;
/** Both offsets read one foot value, so the stack clears the phone dock below 851px. */
const FOOT = {bottom:'var(--bt-toast-foot)'};

/** The one notice outlet. It sits at the document root, outside every window,
 * so a notice stays visible and pressable above a modal. It follows the app's
 * theme and direction, and enters at the bottom centre. */
export function Toaster({label,dismissLabel,contentRef}: {label:string; dismissLabel:string; contentRef:RefObject<HTMLElement|null>}) {
  const client = useSyncExternalStore(still,onClient,onServer);
  const theme = useSyncExternalStore(watchTheme,readTheme,serverTheme);
  const direction = useDirection();
  // Drawn by the outlet itself, so loading this module draws nothing.
  const icons = useMemo(()=>({success:<Check aria-hidden="true"/>,error:<CircleAlert aria-hidden="true"/>,warning:<TriangleAlert aria-hidden="true"/>,info:<Info aria-hidden="true"/>,close:<X aria-hidden="true"/>}),[]);
  const regionRef = useRef<HTMLDivElement|null>(null);
  // The portal draws the region one commit after the outlet mounts, so the
  // outlet connects when the region exists, not on its first client render.
  const [region,setRegion] = useState<HTMLDivElement|null>(null);
  const drawRegion = useCallback((node:HTMLDivElement|null)=>{regionRef.current = node;setRegion(node);},[]);
  // Runs after the library outlet has subscribed, so queued notices reach it.
  useEffect(()=>{
    if (!region) return;
    const release = mountToastOutlet(), room = reserveToastSpace(region,()=>contentRef.current);
    const keyboard = ()=>markMotionInput(region,'keyboard'), pointer = ()=>markMotionInput(region,'pointer');
    window.addEventListener('bt:access-change',clearToasts);window.addEventListener('keydown',keyboard,true);window.addEventListener('pointerdown',pointer,true);
    return ()=>{window.removeEventListener('bt:access-change',clearToasts);window.removeEventListener('keydown',keyboard,true);window.removeEventListener('pointerdown',pointer,true);room.dispose();release();};
  },[region,contentRef]);
  if (!client) return null;
  return <Outlet.Root open modal={false}><Outlet.Portal forceMount><div ref={drawRegion} className="bt-toast-outlet" data-bt-toast-region="" dir={direction.dir} lang={direction.lang}>
    <Notices theme={theme} dir={direction.dir} position="bottom-center" richColors closeButton swipeDirections={['bottom']}
      offset={FOOT} mobileOffset={FOOT} icons={icons} customAriaLabel={label} containerAriaLabel={label}
      toastOptions={{closeButtonAriaLabel:dismissLabel}}/>
    <ToastAccess regionRef={regionRef} label={label}/>
  </div></Outlet.Portal></Outlet.Root>;
}
