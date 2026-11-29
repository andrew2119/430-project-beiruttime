import type { ErrorEnvelope } from './types';
export class ApiError extends Error {
  constructor(public status: number, public code: string, public requestId: string, public details: Record<string,unknown> = {}) { super(code); }
}
// One invocation deadline, body-read budget and support reference.
// Identity owns coordinated refresh; no credential or private response is persisted here.
// A validated read keeps the last body with its entity tag, so a revisit asks
// "has this changed?" and a 304 reuses the kept body instead of the full list.
// The server decides sameness, so a kept body is never shown once it changed.
const validated=new Map<string,{etag:string;body:unknown}>();
const validatedLimit=32;
function keep(path: string, etag: string, body: unknown) {
  validated.delete(path); validated.set(path,{etag,body});
  if(validated.size>validatedLimit) validated.delete(validated.keys().next().value!);
}
async function invoke<T>(path: string, options: RequestInit, format: 'json'|'blob', validate = false): Promise<T> {
  if(!path.startsWith('/api/')) throw new ApiError(400,'invalid_api_path','');
  const deadline=AbortSignal.timeout(4000);
  const signal=options.signal?AbortSignal.any([deadline,options.signal]):deadline;
  const headers=new Headers(options.headers);
  if(!headers.has('Accept')) headers.set('Accept',format==='blob'?'application/octet-stream':'application/json');
  headers.set('X-Request-ID',crypto.randomUUID());
  const kept=validate?validated.get(path):undefined;
  if(kept) headers.set('If-None-Match',kept.etag);
  try {
    const response=await fetch(path,{...options,headers,signal,cache:'no-store',credentials:'same-origin'});
    if(kept&&response.status===304) { keep(path,kept.etag,kept.body); return kept.body as T; }
    if(!response.ok) {
      let envelope:Partial<ErrorEnvelope>={};
      try { envelope=await response.json(); } catch { /* Never display an untrusted HTML/text error. */ }
      const details=envelope.error?.details;
      throw new ApiError(response.status,envelope.error?.code??'http_error',envelope.error?.request_id??response.headers.get('X-Request-ID')??'',details&&typeof details==='object'&&!Array.isArray(details)?details:{});
    }
    const body=format==='blob'?await response.blob():await response.json();
    if(validate) { const etag=response.headers.get('ETag'); if(etag) keep(path,etag,body); else validated.delete(path); }
    return body as T;
  } catch(error) {
    if(error instanceof ApiError||options.signal?.aborted) throw error;
    throw new ApiError(503,'unavailable','');
  }
}
export function request<T>(path: string, options: RequestInit = {}): Promise<T> { return invoke<T>(path,options,'json'); }
/** A public GET the server may answer with 304 when nothing changed since the kept copy. */
export function requestValidated<T>(path: string, options: Omit<RequestInit,'method'|'body'> = {}): Promise<T> { return invoke<T>(path,options,'json',true); }
export function requestBlob(path: string, options: RequestInit = {}): Promise<Blob> { return invoke<Blob>(path,options,'blob'); }
