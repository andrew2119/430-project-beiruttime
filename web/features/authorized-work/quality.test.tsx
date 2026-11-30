import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DocumentHost, Element } from '../../../tests/lanes/L16/L10/native-host';
import type { QualityStanding } from '@contracts/contracts-service/authorized-work/v1';
import en from './en.json';
import ar from './ar.json';

// The fields and buttons report to the test; the section, its state and its words are real.
const state = vi.hoisted(() => ({ locale: 'en' as 'en' | 'ar',
  fields: new Map<string, (value: string) => void>(), buttons: new Map<string, { press?: () => void; disabled: boolean }>(),
  send: vi.fn<(...call: string[]) => Promise<unknown>>() }));
vi.mock('@/shell/locale-context', () => ({ useLocale: () => state.locale }));
vi.mock('./read', () => ({ sendCheck: state.send }));
vi.mock('@beirut-time/ui/foundation', () => {
  const field = ({ id, label, value, onValueChange }: { id: string; label: string; value: string; onValueChange: (value: string) => void }) => {
    state.fields.set(id, onValueChange);
    return <label>{label} {value}</label>;
  };
  return {
    Input: field, Textarea: field,
    Segmented: ({ label, onValueChange }: { label: string; onValueChange: (value: string) => void }) => {
      state.fields.set(label, onValueChange);
      return <span/>;
    },
    Button: ({ children, onClick, disabled }: { children: string; onClick?: () => void; disabled?: boolean }) => {
      state.buttons.set(children, { press: onClick, disabled: Boolean(disabled) });
      return <button>{children}</button>;
    },
    Card: ({ children }: { children: ReactNode }) => <article>{children}</article>,
    State: ({ body, children }: { body: string; children?: ReactNode }) => <div>{body}{children}</div>,
    Skeleton: () => <span/>,
    formatNumber: (value: number) => String(value), formatDateTime: (value: string) => value,
  };
});
import Quality from './quality';
import { ApiError } from '../../lib/api/client';

const standing = (change: Partial<QualityStanding> = {}): QualityStanding =>
  ({ subject_id: 'job-1', status: 'awaiting_check', blocked: null, revision: 2, return_parts: [], checks: [], ...change });
let roots: Root[] = [];
beforeEach(() => { state.locale = 'en'; state.fields.clear(); state.buttons.clear(); state.send.mockReset(); });
afterEach(async () => { for (const root of roots) await act(async () => root.unmount()); roots = []; vi.unstubAllGlobals(); });

const read = (node: Element): string => ((node as unknown as { nodeValue?: string }).nodeValue ?? node.textContent) + node.children.map(read).join('');
async function show(first: QualityStanding) {
  const document = new DocumentHost(), recorded = vi.fn();
  vi.stubGlobal('document', document); vi.stubGlobal('window', document.defaultView); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const page = new Element('div', document), root = createRoot(page as unknown as HTMLElement);
  roots.push(root);
  const draw = async (data: QualityStanding) => {
    state.buttons.clear();
    await act(async () => root.render(<Quality fingerprint="scope-1" organization="shop-1" job="job-1" disabled={false} onRecorded={recorded}
      standing={{ data, error: null, isError: false, isPending: false, refetch: vi.fn() }}/>));
  };
  await draw(first);
  return { page, draw, recorded };
}
const press = (name: string) => act(async () => { state.buttons.get(name)!.press!(); });
const type = (id: string, value: string) => act(async () => { state.fields.get(id)!(value); });
async function fill(fit = 'passed') {
  await type('quality-test-0', 'Timing'); await type('quality-result-0', '+3 s per day');
  await type(`${en.qualityTest} 1: ${en.qualityVerdict}`, 'passed');
  for (const [area, title] of [['condition', en.area_condition], ['fit', en.area_fit], ['returned_parts', en.area_returned_parts]]) {
    await type(`quality-${area}`, `Seen: ${area}`);
    await type(`${title}: ${en.qualityVerdict}`, area === 'fit' ? fit : 'passed');
  }
}

describe.each([['en', en], ['ar', ar]] as const)('the quality check in %s', (locale, words) => {
  it('says what it checks and why this member cannot record it', async () => {
    state.locale = locale;
    const shown = await show(standing({ blocked: 'own_work', return_parts: [{ reference: 'Old gasket', quantity: 1, disposition: 'removed_return' }] }));
    for (const text of [words.qualityAbout, words.quality_awaiting_check, words.quality_own_work, words.qualityParts, 'Old gasket']) {
      expect(read(shown.page)).toContain(text);
    }
    expect(state.fields.size).toBe(0);
    expect(state.buttons.size).toBe(0);
    await shown.draw(standing({ status: 'passed', blocked: 'read_only', checks: [{ checked_at: '2026-11-30T08:00:00+00:00', by_you: false, passed: true,
      tests: [{ name: 'Timing', result: 'In range', passed: true }], condition: { note: 'Clean', passed: true },
      fit: { note: 'Flush', passed: true }, returned_parts: { note: 'None', passed: true } }] }));
    for (const text of [words.quality_passed, words.checkedByOther, 'In range', 'Flush']) expect(read(shown.page)).toContain(text);
    expect(read(shown.page)).not.toContain(words.quality_read_only);
    expect(state.buttons.size).toBe(0);
  });
});

describe('recording a quality check', () => {
  it('waits for every entry, then sends exactly what was entered against the shown revision', async () => {
    const shown = await show(standing());
    expect(state.buttons.get(en.qualitySave)!.disabled).toBe(true);
    await fill('failed');
    expect(state.buttons.get(en.qualitySave)!.disabled).toBe(false);
    state.send.mockResolvedValueOnce(standing({ status: 'reopened' }));
    await press(en.qualitySave);
    expect(state.send).toHaveBeenCalledTimes(1);
    expect(state.send.mock.calls[0]!.slice(0, 3)).toEqual(['scope-1', 'shop-1', 'job-1']);
    expect(JSON.parse(state.send.mock.calls[0]![3]!)).toEqual({ schema_version: 'authorized-work.v1', operation_id: expect.any(String),
      expected_revision: 2, tests: [{ name: 'Timing', result: '+3 s per day', passed: true }],
      condition: { note: 'Seen: condition', passed: true }, fit: { note: 'Seen: fit', passed: false },
      returned_parts: { note: 'Seen: returned_parts', passed: true } });
    expect(shown.recorded).toHaveBeenCalledTimes(1);
    expect(read(shown.page)).not.toContain('Timing');
  });

  it('keeps an unconfirmed check and sends the same one again, even once the job has moved on', async () => {
    const shown = await show(standing());
    await fill('failed');
    state.send.mockRejectedValueOnce(new Error('Response lost'));
    await press(en.qualitySave);
    expect(read(shown.page)).toContain(en.checkUnconfirmed);
    await shown.draw(standing({ status: 'reopened', blocked: 'work_not_complete', revision: 3 }));
    state.send.mockResolvedValueOnce(standing({ status: 'reopened' }));
    await press(en.retry);
    expect(state.send.mock.calls[1]).toEqual(state.send.mock.calls[0]);
    expect(read(shown.page)).not.toContain(en.checkUnconfirmed);
    await shown.draw(standing({ status: 'reopened', blocked: 'work_not_complete', revision: 3 }));
    expect(state.buttons.size).toBe(0);
  });

  it('drops a refused check and says why', async () => {
    const shown = await show(standing());
    await fill();
    state.send.mockRejectedValueOnce(new ApiError(409, 'own_work', ''));
    await press(en.qualitySave);
    expect(read(shown.page)).toContain(en.quality_own_work);
    await shown.draw(standing());
    expect(state.buttons.has(en.retry)).toBe(false);
    expect(state.buttons.has(en.qualitySave)).toBe(true);
    expect(read(shown.page)).toContain('Timing');
  });

  it('offers another check of passed work only when asked', async () => {
    await show(standing({ status: 'passed' }));
    expect(state.buttons.has(en.qualitySave)).toBe(false);
    await press(en.qualityAgain);
    expect(state.buttons.has(en.qualitySave)).toBe(true);
  });
});
