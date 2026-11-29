import { toast as notices, type ExternalToast } from 'sonner';
import { LoaderCircle } from 'lucide-react';
import { Button } from './button';

export type ToastKind = 'info'|'success'|'warning'|'error'|'loading';
export type ToastOptions = {id?:string; description?:string; durationMs?:number; action?:{label:string; run:()=>void|boolean}};

/** A thin pass-through to the notification library. It keeps the page-facing
 * call, one notice per repeated message, our own ids, and a queue for calls made
 * before the one outlet has subscribed, which the library would otherwise drop. */
const READ_LIFETIME_MS = 5000;
type Pending = {id:string; send:()=>void};
const pending:Pending[] = [], repeats = new Map<string,string>();
let mounted = 0, serial = 0;

const repeatKey = (kind:ToastKind,title:string,description?:string) => `${kind}\u0000${title}\u0000${description ?? ''}`;
function forget(id:string|number) {for (const [key,value] of repeats) if (value === id) repeats.delete(key);}
function flush() {for (const call of pending.splice(0)) call.send();}

export function mountToastOutlet() {
  if (mounted) throw new Error('Mount the canonical notification outlet only once.');
  mounted++;let current = true;flush();
  return ()=>{if (!current) return;current = false;mounted--;repeats.clear();};
}
export function clearToasts() {pending.length = 0;repeats.clear();notices.dismiss();}

function show(kind:ToastKind,title:string,options:ToastOptions = {}):string {
  const duration = kind === 'loading' ? Infinity : options.durationMs ?? READ_LIFETIME_MS;
  if (duration !== Infinity && (!Number.isFinite(duration) || duration < 0)) throw new RangeError('Notification lifetime must be nonnegative or Infinity.');
  const key = options.id === undefined && !options.action ? repeatKey(kind,title,options.description) : undefined;
  const id = options.id ?? (key && repeats.get(key)) ?? `bt-notice-${++serial}`;
  forget(id);if (key) repeats.set(key,id);
  const run = options.action?.run;
  const data:ExternalToast = {
    id,description:options.description,duration,
    action:options.action ? <Button raised variant="outline" size="sm" className="bt-toast-action" onClick={()=>{if (run?.() !== false) dismiss(id);}}>{options.action.label}</Button> : undefined,
    onDismiss:item=>forget(item.id),onAutoClose:item=>forget(item.id),
  };
  // A waiting notice is a plain notice with a turning mark: the library's own
  // waiting kind has no close X and ignores a swipe, so it could not be dismissed.
  // Every other kind clears the mark, since an update keeps what it does not name.
  const send = () => {
    if (kind === 'loading') notices(title,{...data,icon:<LoaderCircle className="bt-toast-wait" aria-hidden="true"/>});
    else notices[kind](title,{...data,icon:undefined});
  };
  if (mounted) send();
  else {const index = pending.findIndex(call=>call.id === id);if (index >= 0) pending.splice(index,1);pending.push({id,send});}
  return id;
}
function dismiss(id?:string) {
  if (id === undefined) {pending.length = 0;repeats.clear();notices.dismiss();return;}
  const index = pending.findIndex(call=>call.id === id);if (index >= 0) pending.splice(index,1);
  forget(id);notices.dismiss(id);
}
export const toast = Object.assign((title:string,options?:ToastOptions)=>show('info',title,options),{
  success:(title:string,options?:ToastOptions)=>show('success',title,options),
  warning:(title:string,options?:ToastOptions)=>show('warning',title,options),
  error:(title:string,options?:ToastOptions)=>show('error',title,options),
  loading:(title:string,options?:ToastOptions)=>show('loading',title,options),
  info:(title:string,options?:ToastOptions)=>show('info',title,options),
  dismiss,
});
