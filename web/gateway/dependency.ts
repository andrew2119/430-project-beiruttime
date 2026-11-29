import { routeBudget } from './route-budgets';

// The error envelope every service writes: exactly code, message, request_id and details.
function errorCode(bytes: Uint8Array): string | null {
  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    const record = (item: unknown): item is Record<string, unknown> => item !== null && typeof item === 'object' && !Array.isArray(item);
    if (!record(value) || Object.keys(value).length !== 1 || !record(value.error)) return null;
    const error = value.error;
    return Object.keys(error).length === 4 && typeof error.code === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(error.code)
      && typeof error.message === 'string' && [...error.message].length <= 500
      && typeof error.request_id === 'string' && error.request_id.length > 0 && error.request_id.length <= 200
      && record(error.details) ? error.code : null;
  } catch { return null; }
}

export type Unavailable = { kind: 'unavailable'; dependency: string };
type Circuit = { failures: number; openedAt: number; probing: boolean };
// Independent per-dependency budgets with bounded body and deadline and no retry.
// Up to `concurrency` calls run at once, enough for the burst of reads one page makes.
// When all places are taken, up to `queueLimit` further calls wait in arrival order for a freed place,
// each for at most `queueWaitMs` and never more than half its own deadline; time spent waiting comes
// out of that deadline. A call that finds the queue full, or whose wait runs out, is unavailable at
// once, and these refusals never count toward the circuit.
// Each route group keeps its own circuit, so one failing route never blanks the others of a service.
// The gateway names the group by its registered route; other callers share the service's default group.
// A service's own error envelope is passed on unchanged; a deliberate 503 or 429 is an answer, not a failure.
export class Dependency {
  active = 0;
  private circuits = new Map<string, Circuit>();
  private waiting: (() => void)[] = [];
  constructor(readonly name: string, readonly origin: string, readonly timeoutMs = 1200, readonly concurrency = 16, readonly cooldownMs = 10000,
    readonly queueLimit = 32, readonly queueWaitMs = 1000) {}
  get(path: string, requestId: string) { return this.request('GET',path,requestId); }
  circuit(group = ''): Circuit {
    let circuit = this.circuits.get(group);
    if (!circuit) { circuit = { failures: 0, openedAt: 0, probing: false }; this.circuits.set(group, circuit); }
    return circuit;
  }
  private circuitRefuses(circuit: Circuit) { return circuit.openedAt !== 0 && (Date.now() - circuit.openedAt < this.cooldownMs || circuit.probing); }
  private wait(waitMs: number): Promise<boolean> {
    if (this.waiting.length >= this.queueLimit || waitMs <= 0) return Promise.resolve(false);
    return new Promise(resolve => {
      const timer = setTimeout(() => { this.waiting.splice(this.waiting.indexOf(handoff), 1); resolve(false); }, waitMs);
      const handoff = () => { clearTimeout(timer); resolve(true); };
      this.waiting.push(handoff);
    });
  }
  // Hand a freed place straight to the oldest waiting call so a new arrival cannot take it first.
  private release() { const next = this.waiting.shift(); if (next) next(); else this.active--; }
  async request(method: string, path: string, requestId: string, options: { headers?: HeadersInit; body?: BodyInit; maxResponseBytes?: number; group?: string } = {}): Promise<Response | Unavailable> {
    const {maxResponseBytes=2*1024*1024,group,...requestOptions}=options;
    const circuit = this.circuit(group);
    if (this.circuitRefuses(circuit)) return { kind: 'unavailable', dependency: this.name };
    let budgetMs = this.timeoutMs;
    try { budgetMs = routeBudget(this.name, method, new URL(path, this.origin).pathname) ?? this.timeoutMs; } catch { /* The call below reports the invalid path. */ }
    const arrived = Date.now();
    // Take a free place without yielding, so an uncontended call starts exactly as before.
    if (this.active < this.concurrency) this.active++;
    else {
      if (!await this.wait(Math.min(this.queueWaitMs, budgetMs / 2))) return { kind: 'unavailable', dependency: this.name };
      // The circuit may have opened while this call waited.
      if (this.circuitRefuses(circuit)) { this.release(); return { kind: 'unavailable', dependency: this.name }; }
    }
    const waitedMs = Date.now() - arrived;
    const halfOpen = circuit.openedAt !== 0;
    if (halfOpen) circuit.probing = true;
    const fail = () => { if (++circuit.failures >= 3 || halfOpen) circuit.openedAt = Date.now(); };
    try {
      const headers = new Headers(requestOptions.headers); headers.set('X-Request-ID',requestId);
      const url = new URL(path, this.origin);
      const response = await fetch(url, { method, ...requestOptions, signal: AbortSignal.timeout(budgetMs - waitedMs), redirect: 'error', headers, cache: 'no-store' });
      const serverError = response.status >= 500 || response.status === 429;
      const envelopeCandidate = serverError
        && response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() === 'application/json';
      const report = (code: string | null) => console.warn(JSON.stringify({ level: 'WARNING', event: 'upstream.error', service: this.name,
        method, route: group || url.pathname, status: response.status, code, request_id: requestId }));
      if (serverError && !envelopeCandidate) { report(null); await response.body?.cancel(); throw new Error('upstream'); }
      const responseLimit = envelopeCandidate ? Math.min(maxResponseBytes, 16 * 1024) : maxResponseBytes;
      const reader = response.body?.getReader(); const chunks: Uint8Array[] = []; let size=0;
      if (reader) while (true) { const next=await reader.read(); if(next.done) break; size+=next.value.byteLength; if(size>responseLimit) { await reader.cancel(); if (serverError) report(null); throw new Error('upstream budget'); } chunks.push(next.value); }
      const bytes = new Uint8Array(size); let offset=0; for(const chunk of chunks) { bytes.set(chunk,offset); offset+=chunk.byteLength; }
      if (envelopeCandidate) {
        const code = errorCode(bytes);
        if (response.status >= 500 || code === null) report(code);
        if (code === null) throw new Error('upstream envelope');
        if (response.status >= 500 && response.status !== 503) fail(); else circuit.failures = circuit.openedAt = 0;
      } else circuit.failures = circuit.openedAt = 0;
      const cleanHeaders=new Headers(response.headers); for(const name of ['Content-Encoding','Content-Length','Transfer-Encoding']) cleanHeaders.delete(name);
      return new Response([204,304].includes(response.status) || method==='HEAD' ? null : bytes, {status:response.status,headers:cleanHeaders});
    } catch { fail(); return { kind: 'unavailable', dependency: this.name }; }
    finally { this.release(); if (halfOpen) circuit.probing = false; }
  }
}
