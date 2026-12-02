import { definePageRead } from '@/lib/page-speed/definition';
import { configRead, deviceRead } from './client';
export const pushDeviceRead = definePageRead({key:(device:string,scope:string)=>['browser-push.v1',scope,device],ask:(signal,device,scope)=>deviceRead(device,scope,signal),warm:'open-only',fresh:0});
// Whether the site sends alerts to devices at all; an unavailable answer reads as not switched on.
export const pushConfigRead = definePageRead({key:(scope:string)=>['browser-push.config.v1',scope],ask:(signal,scope)=>configRead(scope,signal),warm:'open-only',fresh:0});
