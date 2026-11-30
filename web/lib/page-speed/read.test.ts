import { describe, expect, it, vi } from 'vitest';
vi.mock('./provider',()=>({usePageReadScope:()=>{throw new Error('not drawn here');}}));
import { following } from './read';
import { FOLLOW } from './definition';

describe('how an open view asks again',()=>{
  it('a followed view asks on its named clock and when the window or network returns',()=>{
    expect(following('live')).toEqual({refetchInterval:FOLLOW.live,refetchOnWindowFocus:true,refetchOnReconnect:true});
    expect(following('steady').refetchInterval).toBe(FOLLOW.steady);
  });
  it('a view that only comes back asks again on return and never on a clock',()=>{
    expect(following(undefined,true)).toEqual({refetchOnWindowFocus:true,refetchOnReconnect:true});
    expect(following(false,true)).not.toHaveProperty('refetchInterval');
  });
  it('a quiet view keeps the scope defaults',()=>{
    expect(following(undefined)).toEqual({});expect(following(false)).toEqual({});
  });
});
