import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CaseDetail, Command, Evidence } from '@contracts/contracts-trust/disputes/v1';
const state = vi.hoisted(()=>({locale:'en' as 'en'|'ar'}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>state.locale}));
vi.mock('@/features/identity/session',()=>({useSession:()=>null,useSessionState:()=>'anonymous',refreshSession:vi.fn(),authenticatedRequest:vi.fn()}));
import { ApiError } from '@/lib/api/client';
import { failureOf, isDenied, refusedForGood } from './api';
import { copy } from './copy';
import { DisputeFields } from './fields';
import { dollars, type Draft } from './model';
import { CaseNotes } from './screen';

const source = (name:string)=>readFileSync(new URL(name,import.meta.url),'utf8');
const operation:Command = {schema_version:'disputes.v1',operation_id:'retained_operation',subject_id:'order_1',organization_id:null,expected_revision:2,source_revision:1,assignment_revision:1,kind:'refund',reason:'Mixed العربية ⌚',evidence:[],amount_minor:500000};
const stored = (reference:string):Evidence=>({reference,sha256:'a'.repeat(64),size:12,media_type:'application/pdf'});

describe('private dispute fields',()=>{
  it('keeps the exact inputs and the selected private file in both languages and shows no reference',()=>{
    const file = new File(['private bytes'],'دليل-private.pdf',{type:'application/pdf'});
    const draft:Draft = {reason:'Mixed العربية ⌚ '.repeat(100),amount:'٥٠٠٠٫٠٠',file,operation};
    const changes:Draft[] = [];
    for (const locale of ['en','ar','en'] as const) {
      const html = renderToStaticMarkup(<DisputeFields locale={locale} draft={draft} onDraft={value=>changes.push(value)} kind="refund" onKind={()=>{throw new Error('Unexpected change');}}
        actions={['refund','release']} locked ready fileInput={null} onSubmit={()=>{throw new Error('Unexpected submit');}}/>);
      expect(html).toContain(draft.reason);
      expect(html).toContain('٥٠٠٠٫٠٠');
      expect(html).not.toContain('retained_operation');
      expect(html).toContain(file.name);
      expect(html).not.toContain('private bytes');
      expect(html).toContain(copy[locale].send.refund);
      expect(html).toMatch(/<input[^>]*type="file"/);
      expect(html).not.toMatch(/<select\b/);
      expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled=""/);
      expect(draft.file).toBe(file);
      expect(draft.operation).toBe(operation);
    }
    expect(changes).toEqual([]);
  });
  it('keys the private screen by account and view, never by language, and stores nothing in the browser',()=>{
    const screen = source('./screen.tsx');
    expect(screen).toContain('key={`${session.access_fingerprint}:${view}`}');
    expect(screen).not.toMatch(/key=\{locale\}|key=\{.*language/);
    expect(source('./fields.tsx')).not.toContain('key=');
    for (const name of ['./screen.tsx','./fields.tsx','./api.ts']) expect(source(name)).not.toMatch(/localStorage|sessionStorage|document\.cookie/);
  });
  it('removes private records for a refused command, read or download',()=>{
    expect(isDenied(new ApiError(403,'forbidden','reference'))).toBe(true);
    expect(isDenied(new ApiError(404,'denied','reference'))).toBe(true);
    expect(isDenied(new ApiError(404,'not_found','reference'))).toBe(true);
    expect(isDenied(new ApiError(401,'unauthorized','reference'))).toBe(true);
    expect(isDenied(new ApiError(503,'unavailable','reference'))).toBe(false);
    const screen = source('./screen.tsx');
    for (const part of [
      'if (denied) return <State kind="locked"',
      "query.queryKey[2] === 'disputes.v1'",
      'cache.removeQueries(filters)',
      'useEffect(()=>{if (refused) onDenied();},[refused,onDenied]);',
      'if (isDenied(cause)) { onDenied();return; }',
      'if (isDenied(cause)) onDenied(); else setFailed(true);',
      'return ()=>controller.abort()',
    ]) expect(screen).toContain(part);
    expect(screen).not.toMatch(/t\.reference|subject\.slice/);
    expect(source('./fields.tsx')).not.toContain('t.reference');
  });
  it('keeps an unconfirmed submission for the same retry and ends only a definite refusal',()=>{
    expect(refusedForGood(new ApiError(503,'unavailable','reference'))).toBe(false);
    expect(refusedForGood(new TypeError('Connection unavailable'))).toBe(false);
    expect(refusedForGood(new ApiError(409,'stale','reference'))).toBe(true);
    expect(failureOf(new ApiError(429,'request_limit','reference'))).toBe('evidence');
    expect(source('./screen.tsx')).toContain('const answer = await send(scope,body,signal);');
  });
  it.each(['en','ar'] as const)('offers every recorded file for download, the decision files included, in %s',locale=>{
    state.locale = locale;
    const record = {reason:'Opening reason',evidence:[stored('one')],response:{reason:'Seller reason',evidence:[stored('two')],by:'seller',at:'2026-11-29T09:00:00Z'},
      decision:{kind:'release',reason:'Decision reason',evidence:[stored('three')],at:'2026-11-29T10:00:00Z'}} as unknown as CaseDetail;
    const html = renderToStaticMarkup(<CaseNotes scope="scope" subject="order_1" record={record} onDenied={()=>{}}/>);
    expect(html.match(/<button\b/g)).toHaveLength(3);
    for (const words of [copy[locale].caseReason,copy[locale].response,copy[locale].decision,'Decision reason']) expect(html).toContain(words);
  });
  it('uses exact integer cents for either digit presentation',()=>{
    expect(dollars('5000.00')).toBe(500000);
    expect(dollars('٥٠٠٠٫٠٠')).toBe(500000);
    for (const value of ['1.001','-1','NaN','Infinity','1e3']) expect(dollars(value)).toBeNull();
  });
  it('has the same words in both languages',()=>{
    expect(Object.keys(copy.en).sort()).toEqual(Object.keys(copy.ar).sort());
    for (const group of ['states','actions','send','failures'] as const) expect(Object.keys(copy.en[group]).sort()).toEqual(Object.keys(copy.ar[group]).sort());
  });
});
