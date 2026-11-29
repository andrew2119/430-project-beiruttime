import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// Plain Node cannot load the shared interface entry, which also exports components,
// so this run resolves it to the formatter module that entry re-exports.
const formatter=new URL('../../../packages/ui/src/foundation/numbers.ts',import.meta.url).href;
registerHooks({resolve:(specifier,context,nextResolve)=>specifier==='@beirut-time/ui/foundation'?{url:formatter,shortCircuit:true}:nextResolve(specifier,context)});
const { formatMinor }=await import('../../../web/features/movement-option/money.ts');

test('USD cents remain exact for display',()=>{
  assert.equal(formatMinor(25000,'USD','en','minor units'),'250.00 USD');
  assert.equal(formatMinor(1,'USD','en','minor units'),'0.01 USD');
  assert.equal(formatMinor(0,'USD','en','minor units'),'0.00 USD');
  assert.equal(formatMinor(25000,'USD','ar','وحدات صغرى'),'٢٥٠٫٠٠ USD');
});
test('LBP keeps its raw integer instead of inventing an exponent',()=>{
  assert.equal(formatMinor(25000000,'LBP','en','minor units'),'25,000,000 LBP · minor units');
  assert.equal(formatMinor(25000000,'LBP','ar','وحدات صغرى'),'٢٥٬٠٠٠٬٠٠٠ LBP · وحدات صغرى');
});
test('non-finite, fractional, negative and unsafe values cannot become prices',()=>{
  for(const value of [Infinity,NaN,.5,-1,Number.MAX_SAFE_INTEGER+1]) assert.throws(()=>formatMinor(value,'USD','en','minor units'),RangeError);
});
