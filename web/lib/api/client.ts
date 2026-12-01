import type { ErrorEnvelope } from './types';
export class ApiError extends Error {
  constructor(public status: number, public code: string, public requestId: string, public details: Record<string,unknown> = {}) { super(code); }
}
// One invocation deadline, body-read budget and support reference.
// Identity owns coordinated refresh; no credential or private response is persisted here.
// A validated read is public: its last body and entity tag stay in memory, so a
// revisit asks "has this changed?" and a 304 reuses that body. A request that
// carries a credential is never validated. Any write from this tab, sign-in and
// sign-out included, empties the store, and a read that was already on its way
// while a write ran keeps nothing.
/** A file transfer may ask for a longer deadline, never more than a minute. */
export type RequestOptions = RequestInit & {deadlineMs?: number};
const validated=new Map<string,{etag:string;body:unknown}>();
const validatedLimit=32;
let writes=0;
export function forgetValidated() { writes+=1; validated.clear(); }
function keep(path: string, etag: string, body: unknown) {
  validated.delete(path); validated.set(path,{etag,body});
  if(validated.size>validatedLimit) validated.delete(validated.keys().next().value!);
}
async function invoke<T>(path: string, options: RequestOptions, format: 'json'|'blob', validate = false): Promise<T> {
  if(!path.startsWith('/api/')) throw new ApiError(400,'invalid_api_path','');
  const deadline=AbortSignal.timeout(Math.min(options.deadlineMs??4000,60000));
  const signal=options.signal?AbortSignal.any([deadline,options.signal]):deadline;
  const headers=new Headers(options.headers);
  if(!headers.has('Accept')) headers.set('Accept',format==='blob'?'application/octet-stream':'application/json');
  headers.set('X-Request-ID',crypto.randomUUID());
  const write=!['GET','HEAD'].includes((options.method??'GET').toUpperCase());
  const validating=validate&&!headers.has('Authorization');
  const seen=writes;
  const kept=validating?validated.get(path):undefined;
  if(kept) headers.set('If-None-Match',kept.etag);
  if(write) forgetValidated();
  const send=()=>fetch(path,{...options,headers,signal,cache:'no-store',credentials:'same-origin'});
  try {
    let response=await send();
    if(kept&&response.status===304) {
      if(seen===writes) { keep(path,kept.etag,kept.body); return kept.body as T; }
      // A write ran while this read was waiting: ask again for the whole answer.
      headers.delete('If-None-Match');
      response=await send();
    }
    if(!response.ok) {
      let envelope:Partial<ErrorEnvelope>={};
      try { envelope=await response.json(); } catch { /* Never display an untrusted HTML/text error. */ }
      const details=envelope.error?.details;
      throw new ApiError(response.status,envelope.error?.code??'http_error',envelope.error?.request_id??response.headers.get('X-Request-ID')??'',details&&typeof details==='object'&&!Array.isArray(details)?details:{});
    }
    // A 204 says there is nothing to answer (a guest's session restore), which is not an outage.
    if(response.status===204) return null as T;
    const body=format==='blob'?await response.blob():await response.json();
    if(validating&&seen===writes) { const etag=response.headers.get('ETag'); if(etag) keep(path,etag,body); else validated.delete(path); }
    return body as T;
  } catch(error) {
    if(error instanceof ApiError||options.signal?.aborted) throw error;
    throw new ApiError(503,'unavailable','');
  } finally {
    if(write) forgetValidated();
  }
}
export function request<T>(path: string, options: RequestOptions = {}): Promise<T> { return invoke<T>(path,options,'json'); }
/** A public GET the server may answer with 304 when nothing changed since the kept copy. */
export function requestValidated<T>(path: string, options: Omit<RequestInit,'method'|'body'> = {}): Promise<T> { return invoke<T>(path,options,'json',true); }
export function requestBlob(path: string, options: RequestInit = {}): Promise<Blob> { return invoke<Blob>(path,options,'blob'); }
