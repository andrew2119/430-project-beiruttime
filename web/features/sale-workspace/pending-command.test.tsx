import { describe, expect, it, vi } from 'vitest';
import { pendingKey, readPending, retainPending, settlePending } from './pending-command';
import fixtures from '../../../packages/contracts-comms/seller-workspace/action-fixtures.json';

describe('unresolved record navigation',()=>{
  it('restores the exact body and original revision address after leaving and reopening',()=>{
    let clear!:()=>void;
    vi.stubGlobal('window',{addEventListener:(_name:string,callback:()=>void)=>{clear=callback;}});
    const key=pendingKey(null,'questions',fixtures.success.row.id);
    const command={operation_id:fixtures.duplicate.row.operation_id!,expected_revision:1,watch_id:fixtures.success.row.watch_id,action:'reply' as const,text:'Answer · إجابة ⌚'};
    const address='/records/questions?expected_revision=1';
    retainPending('test-current',key,{address,command});
    expect(readPending('test-current',key)).toEqual({address,command});
    expect(readPending('test-current',pendingKey('test-business','questions',fixtures.success.row.id))).toBeNull();
    clear();
    expect(readPending('test-current',key)).toBeNull();
    retainPending('test-current',key,{address,command});
    expect(readPending('test-replaced',key)).toBeNull();
    retainPending('test-replaced',key,{address,command});
    settlePending('test-replaced',key);
    expect(readPending('test-replaced',key)).toBeNull();
    vi.unstubAllGlobals();
  });
});
