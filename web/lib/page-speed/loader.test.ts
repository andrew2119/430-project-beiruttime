import { describe, expect, it } from 'vitest';
import { loadWhenOnline } from './loader';

const settle = ()=>new Promise(resolve=>setTimeout(resolve,0));

describe('the deferred page warming code', ()=>{
  it('losing the connection before it arrives leaves the page standing and loads it when the connection returns', async ()=>{
    const target = new EventTarget();
    let online = false, ready = 0, tries = 0;
    loadWhenOnline(async ()=>{tries++;if (!online) throw new Error('ChunkLoadError: Failed to load chunk');return 'mount';},()=>{ready++;},target);
    await settle();
    expect([tries,ready]).toEqual([1,0]);
    online = true;target.dispatchEvent(new Event('online'));
    await settle();
    expect([tries,ready]).toEqual([2,1]);
  });

  it('stops waiting once the page has left', async ()=>{
    const target = new EventTarget();
    let tries = 0;
    const stop = loadWhenOnline(async ()=>{tries++;throw new Error('offline');},()=>{},target);
    await settle();
    stop();target.dispatchEvent(new Event('online'));
    await settle();
    expect(tries).toBe(1);
  });
});
