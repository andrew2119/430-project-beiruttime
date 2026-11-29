import { describe, expect, it } from 'vitest';
import { remember, restore, type Row, type Seen } from './tracking';

const deal = { kind: 'job', businessId: 'b' } as const;
const row = (key: string, state: string, at?: string): Row => ({ key, state, at, deal });

describe('what one tab has already seen', () => {
  it('only records what exists on the first read, so nothing old pops up', () => {
    const seen: Seen = {};
    expect(remember(seen, 'offers', [row('a', 'open'), row('b', 'open')])).toEqual([]);
    expect(remember(seen, 'offers', [row('a', 'open'), row('b', 'open')])).toEqual([]);
  });
  it('announces a new record and a changed one once each', () => {
    const seen: Seen = {};
    remember(seen, 'offers', [row('a', 'open')]);
    expect(remember(seen, 'offers', [row('b', 'open'), row('a', 'accepted')]).map(item => item.key)).toEqual(['b', 'a']);
    expect(remember(seen, 'offers', [row('b', 'open'), row('a', 'accepted')])).toEqual([]);
  });
  it('keeps what it has not answered yet for the next read, the oldest first', () => {
    const seen: Seen = {};
    remember(seen, 'offers', []);
    const rows = ['e', 'd', 'c', 'b', 'a'].map(key => row(key, 'open'));
    expect(remember(seen, 'offers', rows, 3).map(item => item.key)).toEqual(['c', 'b', 'a']);
    expect(remember(seen, 'offers', rows, 3).map(item => item.key)).toEqual(['e', 'd']);
    expect(remember(seen, 'offers', rows, 3)).toEqual([]);
  });
  it('announces the first record of a source that was empty when the tab opened', () => {
    const seen: Seen = {};
    remember(seen, 'inbox', []);
    expect(remember(seen, 'inbox', [row('a', '1', '2026-11-29T10:00:00Z')])).toHaveLength(1);
  });
  it('keeps an older record that scrolls into a short list quiet', () => {
    const seen: Seen = {};
    remember(seen, 'inbox', [row('a', '1', '2026-11-29T10:00:00Z')]);
    const answer = [row('old', '1', '2026-11-28T10:00:00Z'), row('new', '1', '2026-11-29T10:00:01Z')];
    expect(remember(seen, 'inbox', answer).map(item => item.key)).toEqual(['new']);
  });
  it('says nothing for a change that carries no deal, and still records it', () => {
    const seen: Seen = {};
    remember(seen, 'offers', [{ key: 'a', state: 'open' }]);
    expect(remember(seen, 'offers', [{ key: 'a', state: 'closed' }])).toEqual([]);
    expect(seen.offers.items.a).toBe('closed');
  });
  it('keeps each source apart and bounds what it holds', () => {
    const seen: Seen = {};
    remember(seen, 'one', []);
    expect(remember(seen, 'two', [row('a', 'open')])).toEqual([]);
    for (let at = 0; at < 9; at++) remember(seen, 'one', Array.from({ length: 50 }, (_, index) => row(`${at}-${index}`, 'open')));
    expect(Object.keys(seen.one.items).length).toBeLessThanOrEqual(400);
  });
  it('reads its own saved memory back and starts afresh on anything else', () => {
    const seen: Seen = {};
    remember(seen, 'offers', [row('a', 'open')]);
    expect(restore(JSON.stringify(seen))).toEqual(seen);
    for (const saved of [null, '', 'not json', '[]', '4', '{"offers":{"since":"x","items":{}}}', '{"offers":{"since":0,"items":{"a":1}}}']) {
      expect(restore(saved)).toEqual({});
    }
  });
});
