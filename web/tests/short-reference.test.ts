import { describe, expect, it } from 'vitest';
import { shortReference } from '../lib/short-reference';

describe('short reference', () => {
  it('cuts a full record reference to the part a person can read aloud', () => {
    expect(shortReference('3f9a1c2e-7b4d-4e8f-9a6b-1c2d3e4f5a6b')).toBe('3F9A1C2E');
  });
  it('leaves anything else as written', () => {
    for (const value of ['request-1', 'CAL-1', '', '3f9a1c2e']) expect(shortReference(value)).toBe(value);
  });
});
