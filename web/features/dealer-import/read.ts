import { definePageRead } from '@/lib/page-speed/definition';
import { request } from '@/lib/api/client';

/** Each business's own public record names it; one that cannot be read is simply left unnamed. */
export const namesRead = definePageRead({
  key:(ids:string)=>['dealer-import-names.v1',ids],
  ask:(signal:AbortSignal,ids:string)=>Promise.all(ids.split(',').map(id=>
    request<{id:string;public_name:string}>(`/api/web/v1/identity/v1/businesses/${encodeURIComponent(id)}`,{signal}).catch(()=>null))),
  warm:'open-only',fresh:0,
});
