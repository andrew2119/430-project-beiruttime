import { describe, expect, it } from 'vitest';
import ar from './quote-ar.json';
import en from './quote-en.json';
import { lineLabel } from './builtin-line';

describe('the assessment service\'s own labour line',()=>{
  it('is named in the page language by its key',()=>{
    expect(lineLabel(ar,{label:'Workshop labor',builtin_key:'workshop_labor'})).toBe('عمل الورشة');
    expect(lineLabel(en,{label:'Workshop labor',builtin_key:'workshop_labor'})).toBe('Workshop labor');
  });
  it('leaves every other line exactly as typed, whatever its words',()=>{
    expect(lineLabel(ar,{label:'Workshop labor',builtin_key:null})).toBe('Workshop labor');
    expect(lineLabel(ar,{label:'Workshop labor'})).toBe('Workshop labor');
    expect(lineLabel(ar,{label:'Crystal',builtin_key:null})).toBe('Crystal');
  });
});
