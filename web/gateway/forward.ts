import { gatewayRegistrations } from '@/registry-loader';
import { dependencies, requestId, privateHeaders, sampleEntry, serviceNames } from '@/lib/bff/status';
import type { ServiceName } from '@/lib/api/types';
import type { Role } from '@/registry-types';
import { validatedBrowserOrigin } from './origin';

const sessionSlot=/^[A-Za-z0-9_-]{22}$/;
function error(status: number, code: string, id: string) {
  return Response.json({ error: { code, message: status===503 ? 'Service is temporarily unavailable.' : 'The request could not be completed.', request_id:id, details:{} } },{status,headers:privateHeaders(id)});
}
const entityTag=/^(?:W\/)?"[\x21\x23-\x7e]{1,200}"$/;
export function pathMatches(pattern: string, parts: string[]) {
  const expected=pattern.split('/').slice(1);
  return parts.length===expected.length && parts.every((part,i)=>/^[A-Za-z0-9_.-]{1,200}$/.test(part) && part!=='.' && part!=='..' && (expected[i].startsWith(':') || part===expected[i]));
}
export async function readBody(request: Request, maxBytes: number) {
  const reader=request.body?.getReader(); if(!reader) return undefined;
  const chunks:Uint8Array[]=[]; let size=0;
  while(true) { const next=await reader.read(); if(next.done) break; size+=next.value.length; if(size>maxBytes) { await reader.cancel(); throw new Error('body budget'); } chunks.push(next.value); }
  const bytes=new Uint8Array(size); let offset=0; for(const chunk of chunks) { bytes.set(chunk,offset); offset+=chunk.length; } return bytes;
}
export async function forward(request: Request, context: { params: Promise<{ service: string; path: string[] }> }) {
  const id=requestId(request); const {service,path}=await context.params;
  if(!serviceNames.includes(service as ServiceName)) return error(404,'not_found',id);
  const endpoint=gatewayRegistrations.find(e=>e.service===service && e.methods.includes(request.method as 'GET') && pathMatches(e.path,path));
  if(!endpoint) return error(404,'not_found',id);
  const validatedOrigin=validatedBrowserOrigin(request);
  if(!['GET','HEAD'].includes(request.method) && !validatedOrigin) return error(403,'invalid_origin',id);
  const authorization=request.headers.get('Authorization');
  if(!endpoint.roles.includes('public')) {
    if(!authorization?.startsWith('Bearer ')) return error(401,'unauthorized',id);
    const identity=await dependencies.get('identity')!.request('GET','/internal/v1/principal',id,{headers:{Authorization:authorization}});
    if(!(identity instanceof Response)) return error(503,'unavailable',id);
    if(identity.status===401) return error(401,'unauthorized',id);
    if(identity.status===403) return error(403,'forbidden',id);
    if(!identity.ok) return error(503,'unavailable',id);
    let roles:Role[]=[];
    try { const principal=await identity.json(); if(!principal.actor?.subject_id || !Array.isArray(principal.roles)) return error(401,'unauthorized',id); roles=principal.roles; } catch { return error(503,'unavailable',id); }
    if(!endpoint.roles.some(role=>roles.includes(role))) return error(403,'forbidden',id);
  }
  const headers=new Headers();
  // Identity's own CSRF guard must receive the browser origin already validated here.
  if(validatedOrigin) headers.set('Origin',validatedOrigin);
  for(const key of ['Authorization','Content-Type','Idempotency-Key','If-Match','If-None-Match','Accept-Language']) { const value=request.headers.get(key); if(value) headers.set(key,value); }
  if(service==='identity' && endpoint.forwardCookies?.length) {
    // A sample tab names its session slot; only that slot's refresh cookie travels with it.
    const slot=request.headers.get('X-BT-Session-Slot');
    if(slot!==null && !sessionSlot.test(slot)) return error(400,'invalid_session_slot',id);
    let allowed=endpoint.forwardCookies;
    if(slot!==null) {
      allowed=endpoint.forwardCookies.includes('bt_refresh') ? ['bt_refresh_s_'+slot] : [];
      if(allowed.length) headers.set('X-BT-Session-Slot',slot);
    }
    const cookies=(request.headers.get('Cookie')??'').split(';').filter(c=>allowed.includes(c.trim().split('=')[0]));
    if(cookies.length) headers.set('Cookie',cookies.join(';'));
  }
  let body:Uint8Array|undefined;
  try { if(!['GET','HEAD'].includes(request.method)) body=await readBody(request,endpoint.maxBodyBytes??1024*1024); } catch { return error(413,'body_too_large',id); }
  const query=new URL(request.url).search;
  const target=service==='identity' && endpoint.path==='/v1/demo-entry/sessions' ? sampleEntry : dependencies.get(service as ServiceName)!;
  const upstream=await target.request(request.method,'/'+path.map(encodeURIComponent).join('/')+query,id,{headers,body:body as BodyInit|undefined,maxResponseBytes:endpoint.maxResponseBytes,group:endpoint.path});
  if(!(upstream instanceof Response)) return error(503,'unavailable',id);
  const responseHeaders=new Headers(privateHeaders(id));
  responseHeaders.set('Content-Type',upstream.headers.get('Content-Type')??'application/json');
  // A list read the server can validate keeps its validator, so a revisit can ask whether it changed.
  const etag=upstream.headers.get('ETag');
  if(etag && entityTag.test(etag)) responseHeaders.set('ETag',etag);
  if(service==='identity' && endpoint.forwardCookies?.length) for(const cookie of upstream.headers.getSetCookie()) responseHeaders.append('Set-Cookie',cookie);
  return new Response(upstream.body,{status:upstream.status,headers:responseHeaders});
}
