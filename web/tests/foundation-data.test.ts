import { afterEach, describe, expect, it, vi } from 'vitest';
import { initialList, updateList, finishListExit } from '../../packages/ui/src/foundation/list-model';
import { filterSelectOptions, matchingChoice } from '../../packages/ui/src/foundation/select-model';
import { createSelectRuntime } from '../../packages/ui/src/foundation/select-runtime';
import { decodeFrame, type FrameAnswer } from '../../packages/ui/src/foundation/image-decode';
import { formatAmount, formatCount } from '@beirut-time/ui/foundation';
import { clearToasts, mountToastOutlet, toast } from '../../packages/ui/src/foundation/toast-store';
import { COPY } from '../internal/components/copy';
import { DATA_MODES, boardData, pageOf, reviewLocale, reviewMode } from '../internal/components/model';
const key = (item:{id:string})=>item.id;
const first = {id:'a'}, second = {id:'b'}, added = {id:'c'};
const notices = vi.hoisted(()=>Object.assign(vi.fn(),{info:vi.fn(),success:vi.fn(),warning:vi.fn(),error:vi.fn(),loading:vi.fn(),dismiss:vi.fn()}));
// The ui package resolves the library from its own folder.
vi.mock('../../packages/ui/node_modules/sonner',()=>({toast:notices,Toaster:()=>null}));
type Sent = {id:string; duration:number; description?:string; onDismiss:(item:{id:string|number})=>void; onAutoClose:(item:{id:string|number})=>void};
function sent(kind:'info'|'success'|'warning'|'error'|'loading') {return (notices[kind] as ReturnType<typeof vi.fn>).mock.calls as [string,Sent][];}
let outlet:(()=>void)|undefined;
afterEach(()=>{outlet?.();outlet = undefined;clearToasts();vi.clearAllMocks();vi.useRealTimers();vi.unstubAllGlobals();});
describe('live keyed data ownership',()=>{
  it('paints initial data steadily and rejects ambiguous keys',()=>{
    const list = initialList([first,second],key);expect([...list.phases.values()]).toEqual(['steady','steady']);
    expect(()=>initialList([first,first],key)).toThrow(/unique/);expect(()=>initialList([NaN],value=>value)).toThrow(/finite/);
  });
  it('retains a removing entrance once and reverses an undo without restarting entry',()=>{
    const initial = initialList([first,second],key), arrived = updateList(initial,[first,second,added],key,()=>true,true);
    expect(arrived.phases.get('c')).toBe('enter');
    const leaving = updateList(arrived,[first,second],key,()=>true,true);expect(leaving.phases.get('c')).toBe('exit');expect(leaving.order).toEqual(['a','b','c']);
    const undone = updateList(leaving,[first,second,added],key,()=>true,true);expect(undone.phases.get('c')).toBe('resume');
    expect(finishListExit(undone,'c')).toBe(undone);expect(finishListExit(leaving,'c').order).toEqual(['a','b']);
  });
  it('holds gaps only until exit and preserves order across reorder/empty',()=>{
    const list = initialList([first,second,added],key), leaving = updateList(list,[added,first],key,()=>true,true);
    expect(leaving.order.filter(id=>id !== 'b')).toEqual(['c','a']);expect(leaving.phases.get('b')).toBe('exit');
    const empty = updateList(list,[],key,()=>true,true);expect(empty.order).toHaveLength(3);expect([...empty.phases.values()]).toEqual(['exit','exit','exit']);
  });
  it('new scopes, keyboard changes and disjoint data replacements never retain old records',()=>{
    const list = initialList([first,second],key);
    expect(updateList(list,[added],key,()=>true,true).atomic).toBe(true);
    const keyboard = updateList(list,[first,added],key,()=>true,false);expect(keyboard.order).toEqual(['a','c']);expect([...keyboard.phases.values()]).toEqual(['steady','steady']);
    expect(initialList([added],key).items.has('a')).toBe(false);
  });
  it('requires explicit live eligibility and remembers previously shown keys',()=>{
    const list = initialList([first],key);expect(updateList(list,[first,added],key,undefined,true).phases.get('c')).toBe('steady');
    const departed = finishListExit(updateList(list,[],key,()=>true,true),'a');
    const seen = vi.fn(()=>false);updateList(departed,[first,added],key,seen,true);
    // A disjoint replacement stays atomic, even if a key has been seen.
    expect(seen).not.toHaveBeenCalled();
  });
});
describe('intent-only select implementation and model',()=>{
  it('does not read until intent; deduplicates pending work and has a stable server frame',async()=>{
    let resolve!:(value:{SelectOptions:()=>null})=>void;const read = vi.fn(()=>new Promise<{SelectOptions:()=>null}>(done=>{resolve = done;}));
    const runtime = createSelectRuntime(read), changed = vi.fn(), stop = runtime.subscribe(changed);
    expect(read).not.toHaveBeenCalled();expect(runtime.current().status).toBe('idle');const server = runtime.server();
    const firstLoad = runtime.load(), secondLoad = runtime.load();expect(firstLoad).toBe(secondLoad);expect(read).toHaveBeenCalledOnce();expect(runtime.current().status).toBe('loading');
    const Component = ()=>null;resolve({SelectOptions:Component});await firstLoad;expect(runtime.current()).toEqual({component:Component,status:'ready'});expect(runtime.server()).toBe(server);expect(server.status).toBe('idle');
    await runtime.load();expect(read).toHaveBeenCalledOnce();expect(changed).toHaveBeenCalledTimes(2);stop();
  });
  it('resolves failed warming quietly and retries a later intent',async()=>{
    const Component = ()=>null, read = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({SelectOptions:Component});
    const runtime = createSelectRuntime(read);await expect(runtime.load()).resolves.toBeUndefined();expect(runtime.current().status).toBe('error');await runtime.load();expect(read).toHaveBeenCalledTimes(2);expect(runtime.current().component).toBe(Component);
  });
  it('uses locale-aware real filtering, normalization, wrap and disabled-skipping typeahead',()=>{
    const options = [{value:'a',label:'Alpha'},{value:'b',label:'Another',disabled:true},{value:'c',label:'أوميغا'},{value:'d',label:'ＡＬＰＩＮＥ'}];
    expect(filterSelectOptions(options,'alp','en').map(item=>item.value)).toEqual(['a','d']);expect(filterSelectOptions(options,'أو','ar').map(item=>item.value)).toEqual(['c']);expect(filterSelectOptions(options,'missing','en')).toEqual([]);
    expect(matchingChoice(options,'a',0,'en')).toBe(3);expect(matchingChoice(options,'a',3,'en')).toBe(0);expect(matchingChoice(options,'z',0,'en')).toBe(-1);
  });
});
describe('decoded pixels belong to the current image element',()=>{
  it('holds the placeholder through decode and marks a cached answer atomic',async()=>{
    let done!:()=>void;const image = {naturalWidth:100,decode:()=>new Promise<void>(resolve=>{done = resolve;})} as HTMLImageElement;
    const settle = vi.fn(), work = decodeFrame(image,'/watch.webp',true,()=>true,settle);expect(settle).not.toHaveBeenCalled();done();await work;expect(settle).toHaveBeenCalledWith({src:'/watch.webp',state:'ready',instant:true});
  });
  it('ignores stale decoded pixels after a source change or unmount',async()=>{
    let done!:()=>void, current = true;const image = {naturalWidth:100,decode:()=>new Promise<void>(resolve=>{done = resolve;})} as HTMLImageElement, answers:FrameAnswer[] = [];
    const work = decodeFrame(image,'/old.webp',false,()=>current,answer=>answers.push(answer));current = false;done();await work;expect(answers).toEqual([]);
  });
  it('keeps fallback on failure and a zero-sized decoded answer',async()=>{
    const settle = vi.fn();await decodeFrame({naturalWidth:0,decode:()=>Promise.resolve()} as HTMLImageElement,'/zero.webp',false,()=>true,settle);await decodeFrame({decode:()=>Promise.reject(new Error('bad'))} as HTMLImageElement,'/bad.webp',false,()=>true,settle);
    expect(settle.mock.calls).toEqual([[{src:'/zero.webp',state:'error'}],[{src:'/bad.webp',state:'error'}]]);
  });
});
describe('canonical notification pass-through',()=>{
  it('owns only one outlet and forgets every repeat identity on release',()=>{
    outlet = mountToastOutlet();expect(()=>mountToastOutlet()).toThrow(/only once/);
    const first = toast.info('private');outlet();outlet();outlet = mountToastOutlet();
    expect(toast.info('private')).not.toBe(first);
  });
  it('holds calls made before the outlet and sends only the newest per id once it mounts',()=>{
    toast.error('Unavailable',{id:'request',description:'Try again'});toast.error('Unavailable',{id:'request',description:'Later'});
    expect(notices.error).not.toHaveBeenCalled();
    outlet = mountToastOutlet();
    expect(sent('error')).toEqual([['Unavailable',expect.objectContaining({id:'request',description:'Later',duration:5000})]]);
  });
  it('refreshes an identical still-open implicit no-action notice under the same id',()=>{
    outlet = mountToastOutlet();const first = toast.error('Unavailable',{description:'Try again'});
    expect(toast.error('Unavailable',{description:'Try again'})).toBe(first);
    expect(sent('error').map(([,data])=>data.id)).toEqual([first,first]);
  });
  it('keeps kind/title/description differences, actions and explicit update streams independent',()=>{
    outlet = mountToastOutlet();
    const ids = [toast.error('Unavailable',{description:'Try again'}),toast.warning('Unavailable',{description:'Try again'}),toast.error('Other',{description:'Try again'}),toast.error('Unavailable',{description:'Later'}),toast.error('Unavailable')];
    expect(new Set(ids).size).toBe(5);
    const action = {label:'Undo',run:()=>{}}, a = toast.error('Unavailable',{description:'Try again',action}), b = toast.error('Unavailable',{description:'Try again',action});
    expect(a).not.toBe(b);expect(ids).not.toContain(a);
    expect(toast.error('Unavailable',{id:'owned',description:'Try again'})).toBe('owned');
    expect(toast.error('Unavailable',{description:'Try again'})).toBe(ids[0]);
    toast.success('Done',{id:'owned'});
    expect(sent('success')).toEqual([['Done',expect.objectContaining({id:'owned'})]]);
  });
  it('never reuses a repeat identity once its notice closed',()=>{
    outlet = mountToastOutlet();
    const dismissed = toast.error('Unavailable');sent('error')[0][1].onDismiss({id:dismissed});
    const expired = toast.error('Unavailable');expect(expired).not.toBe(dismissed);sent('error')[1][1].onAutoClose({id:expired});
    const closed = toast.error('Unavailable');expect(closed).not.toBe(expired);toast.dismiss(closed);
    expect(notices.dismiss).toHaveBeenCalledWith(closed);
    expect(toast.error('Unavailable')).not.toBe(closed);
  });
  it('an invalid repeat update throws and leaves the shown notice alone',()=>{
    outlet = mountToastOutlet();const id = toast.error('Unavailable',{durationMs:1000});
    expect(()=>toast.error('Unavailable',{durationMs:Number.NaN})).toThrow(RangeError);
    expect(sent('error')).toHaveLength(1);expect(notices.dismiss).not.toHaveBeenCalled();
    expect(toast.error('Unavailable')).toBe(id);
  });
  it('rejects invalid lifetimes and keeps a dismissible loading notice until it is replaced',()=>{
    expect(()=>toast.info('Invalid',{durationMs:Number.NaN})).toThrow(RangeError);expect(()=>toast.info('Invalid',{durationMs:-1})).toThrow(RangeError);
    outlet = mountToastOutlet();const id = toast.loading('Pending',{durationMs:10});
    expect(notices.mock.calls).toEqual([['Pending',expect.objectContaining({id,duration:Infinity,icon:expect.anything()})]]);expect(notices.loading).not.toHaveBeenCalled();
  });
});
describe('exact numbers and complete local drawing-board pagination',()=>{
  it('formats decimal strings without floating point rounding and validates missing/unsafe values',()=>{
    expect(formatAmount('9000000000000000.99','en','USD','Missing')).toBe('9,000,000,000,000,000.99 USD');expect(formatAmount('0.01','en','USD','Missing')).toBe('0.01 USD');expect(formatAmount('0.001','en','USD','Missing')).toBe('Missing');expect(formatAmount(null,'ar','USD','غير متاح')).toBe('غير متاح');
    expect(formatCount(NaN,'en',COPY.en.counts,'Missing')).toBe('Missing');expect(formatCount(Number.MAX_SAFE_INTEGER+1,'en',COPY.en.counts,'Missing')).toBe('Missing');expect(formatCount(0,'en',COPY.en.counts,'Missing')).toBe('0 watches');expect(formatCount(2,'ar',COPY.ar.counts,'Missing')).toBe('ساعتان');expect(formatAmount('1234.90','ar','USD','Missing')).toContain('١٬٢٣٤٫٩٠');
  });
  it('offers every stable data mode and reaches all 1000 independent records in bounded pages',()=>{
    expect(DATA_MODES).toEqual(['demo','worst','empty','one','thousand']);expect(reviewMode('invalid')).toBe('demo');expect(reviewLocale(['ar'],'ar')).toBe('ar');expect(reviewLocale('en','ar')).toBe('en');
    const items = boardData('thousand'), all = Array.from({length:pageOf(items,0).pages},(_,page)=>pageOf(items,page).items).flat();expect(all).toHaveLength(1000);expect(new Set(all.map(item=>item.id)).size).toBe(1000);expect(pageOf(items,999).items).toHaveLength(4);expect(pageOf(items,NaN).page).toBe(0);expect(pageOf([],2)).toEqual({items:[],total:0,page:0,pages:1});expect(boardData('one')).toHaveLength(1);expect(boardData('empty')).toHaveLength(0);
  });
});
