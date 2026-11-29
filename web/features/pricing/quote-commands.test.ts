import { describe, expect, it } from 'vitest';
import { stableOperation } from './quote-commands';

describe('price commands', () => {
  it('reuses one key while the same command is retried and gives a changed command its own', () => {
    const keys = new Map<string, string>();
    let next = 0;
    const create = () => `key-${++next}`;
    const first = stableOperation(keys, { price_minor: 500000 }, create);
    expect(stableOperation(keys, { price_minor: 500000 }, create)).toBe(first);
    expect(stableOperation(keys, { price_minor: 600000 }, create)).not.toBe(first);
    expect(keys.size).toBe(2);
  });
});
