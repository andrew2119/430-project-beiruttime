import { describe, expect, it } from 'vitest';
import { parseDollars, showDollars } from './money';

describe('intake dollar amounts',()=>{
  it.each([['0',0],['0.01',1],['5000',500000],['٥٠٠٠٫٢٥',500025],['۵۰۰۰.۲۵',500025],['999999999.99',99999999999]])('preserves exact cents for %s',(input,cents)=>{
    expect(parseDollars(input)).toBe(cents);
    expect(parseDollars(showDollars(cents))).toBe(cents);
  });
  it.each(['-1','1.001','1e3','','1,000','Infinity','1000000000','💵','١a'])('rejects invalid input %s',input=>{
    expect(parseDollars(input)).toBeNull();
  });
});
