'use client';

import { toast as notice, type ToastOptions } from './foundation/toast-store';
export { Toaster } from './foundation/toaster';

/** The older call shape, carried onto the one notice outlet: `duration` is in
 * milliseconds and an action closes its notice once it has run. */
type Options = {id?:string; description?:string; duration?:number; action?:{label:string; onClick:()=>void}};
const carry = ({id,description,duration,action}:Options = {}):ToastOptions => ({id,description,durationMs:duration,action:action && {label:action.label,run:()=>action.onClick()}});
export const toast = Object.assign((title:string,options?:Options)=>notice(title,carry(options)),{
  success:(title:string,options?:Options)=>notice.success(title,carry(options)),
  warning:(title:string,options?:Options)=>notice.warning(title,carry(options)),
  error:(title:string,options?:Options)=>notice.error(title,carry(options)),
  info:(title:string,options?:Options)=>notice.info(title,carry(options)),
  loading:(title:string,options?:Options)=>notice.loading(title,carry(options)),
  dismiss:(id?:string)=>notice.dismiss(id),
});
