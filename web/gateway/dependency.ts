import { publicationPath, routeBudget } from './route-budgets';

function isPublicationPending(bytes: Uint8Array): boolean {
  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    const record = (item: unknown): item is Record<string, unknown> => item !== null && typeof item === 'object' && !Array.isArray(item);
    if (!record(value) || Object.keys(value).length !== 1 || !record(value.error)) return false;
    const error = value.error;
    return Object.keys(error).length === 4 && error.code === 'publication_review_pending'
      && typeof error.message === 'string' && [...error.message].length <= 500
      && typeof error.request_id === 'string' && error.request_id.length > 0 && error.request_id.length <= 200
      && record(error.details);
  } catch { return false; }
}

export type Unavailable = { kind: 'unavailable'; dependency: string };
// Independent per-dependency budgets with bounded body and deadline and no retry.
// Up to `concurrency` calls run at once, enough for the burst of reads one page makes.
// When all places are taken, up to `queueLimit` further calls wait in arrival order for a freed place,
// each for at most `queueWaitMs` and never more than half its own deadline; time spent waiting comes
// out of that deadline. A call that finds the queue full, or whose wait runs out, is unavailable at
// once, and these refusals never count toward the circuit.
export class Dependency {
  active = 0; failures = 0; openedAt = 0; probing = false;
  private waiting: (() => void)[] = [];
  constructor(readonly name: string, readonly origin: string, readonly timeoutMs = 1200, readonly concurrency = 16, readonly cooldownMs = 10000,
    readonly queueLimit = 32, readonly queueWaitMs = 1000) {}
  get(path: string, requestId: string) { return this.request('GET',path,requestId); }
  private circuitRefuses() { return this.openedAt !== 0 && (Date.now() - this.openedAt < this.cooldownMs || this.probing); }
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
  async request(method: string, path: string, requestId: string, options: { headers?: HeadersInit; body?: BodyInit; maxResponseBytes?: number } = {}): Promise<Response | Unavailable> {
    if (this.circuitRefuses()) return { kind: 'unavailable', dependency: this.name };
    let budgetMs = this.timeoutMs;
    try { budgetMs = routeBudget(this.name, method, new URL(path, this.origin).pathname) ?? this.timeoutMs; } catch { /* The call below reports the invalid path. */ }
    const arrived = Date.now();
    // Take a free place without yielding, so an uncontended call starts exactly as before.
    if (this.active < this.concurrency) this.active++;
    else {
      if (!await this.wait(Math.min(this.queueWaitMs, budgetMs / 2))) return { kind: 'unavailable', dependency: this.name };
      // The circuit may have opened while this call waited.
      if (this.circuitRefuses()) { this.release(); return { kind: 'unavailable', dependency: this.name }; }
    }
    const waitedMs = Date.now() - arrived;
    const halfOpen = this.openedAt !== 0;
    if (halfOpen) this.probing = true;
    try {
      const headers = new Headers(options.headers); headers.set('X-Request-ID',requestId);
      const {maxResponseBytes=2*1024*1024,...requestOptions}=options;
      const url = new URL(path, this.origin);
      const isCatalogPublication = this.name === 'catalog' && method === 'POST'
        && publicationPath.test(url.pathname);
      const response = await fetch(url, { method, ...requestOptions, signal: AbortSignal.timeout(budgetMs - waitedMs), redirect: 'error', headers, cache: 'no-store' });
      const pendingCandidate = isCatalogPublication
        && response.status === 503 && response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() === 'application/json';
      const responseLimit = pendingCandidate ? Math.min(maxResponseBytes, 16 * 1024) : maxResponseBytes;
      if ((response.status >= 500 && !pendingCandidate) || response.status === 429) { await response.body?.cancel(); throw new Error('upstream'); }
      const reader = response.body?.getReader(); const chunks: Uint8Array[] = []; let size=0;
      if (reader) while (true) { const next=await reader.read(); if(next.done) break; size+=next.value.byteLength; if(size>responseLimit) { await reader.cancel(); throw new Error('upstream budget'); } chunks.push(next.value); }
      const bytes = new Uint8Array(size); let offset=0; for(const chunk of chunks) { bytes.set(chunk,offset); offset+=chunk.byteLength; }
      if (pendingCandidate && !isPublicationPending(bytes)) throw new Error('upstream envelope');
      this.failures = this.openedAt = 0;
      const cleanHeaders=new Headers(response.headers); for(const name of ['Content-Encoding','Content-Length','Transfer-Encoding']) cleanHeaders.delete(name);
      return new Response([204,304].includes(response.status) || method==='HEAD' ? null : bytes, {status:response.status,headers:cleanHeaders});
    } catch { if (++this.failures >= 3 || halfOpen) this.openedAt = Date.now(); return { kind: 'unavailable', dependency: this.name }; }
    finally { this.release(); if (halfOpen) this.probing = false; }
  }
}
