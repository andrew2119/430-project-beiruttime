import { describe, expect, it } from 'vitest';
import { recovery } from './recovery';

describe('private import recovery',()=>{
 it('retains the operation after unknown or unavailable responses',()=>{
  for(const status of [undefined,408,429,500,502,503,504])expect(recovery(status)).toBe('retry');
 });
 it('allows correcting definitively rejected tables',()=>{
  for(const status of [400,409,413,422])expect(recovery(status)).toBe('correct');
 });
 it('clears private state when access is lost',()=>{
  expect(recovery(401)).toBe('clear');expect(recovery(403)).toBe('clear');
 });
});
