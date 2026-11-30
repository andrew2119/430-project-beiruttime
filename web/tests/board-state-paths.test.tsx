import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Children, isValidElement, type ReactElement } from 'react';
import { Button, Dialog, DialogContent, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, Input, Popover, PopoverContent, ScrollRegion, Select, Sheet, SheetContent, State, type SelectProps } from '@beirut-time/ui/foundation';
import { SelectOptions } from '../../packages/ui/src/foundation/select-options';
import { clearToasts, mountToastOutlet } from '../../packages/ui/src/foundation/toast-store';
import { createDeliveryGate } from '../internal/components/select-delivery';
import { boardBoundary } from '../internal/components/boundary';
import { MenuExample, PopupExample, SurfaceCases, ToastCase } from '../internal/components/surface-cases';
const hooks = vi.hoisted(()=>({slots:[] as unknown[],cursor:0,dir:'ltr',effects:[] as (()=>unknown)[]}));
vi.mock('react',async()=>{
  const real = await vi.importActual<typeof import('react')>('react');
  return {...real,useId:()=> 'review-field',useCallback:(fn:unknown)=>fn,useEffect:(run:()=>unknown)=>{hooks.effects.push(run);},useLayoutEffect:()=>{},useContext:()=>({dir:hooks.dir,lang:hooks.dir === 'rtl' ? 'ar' : 'en'}),useSyncExternalStore:(_subscribe:unknown,get:()=>unknown)=>get(),useRef:(initial:unknown)=>{const at = hooks.cursor++;if (!(at in hooks.slots)) hooks.slots[at] = {current:initial};return hooks.slots[at];},useState:(initial:unknown)=>{const slots = hooks.slots,at = hooks.cursor++;if (!(at in slots)) slots[at] = typeof initial === 'function' ? initial() : initial;return [slots[at],(next:unknown)=>{slots[at] = typeof next === 'function' ? next(slots[at]) : next;}];}};
});
const notices = vi.hoisted(()=>Object.assign(vi.fn(),{info:vi.fn(),success:vi.fn(),warning:vi.fn(),error:vi.fn(),loading:vi.fn(),dismiss:vi.fn()}));
// The ui package resolves the library from its own folder.
vi.mock('../../packages/ui/node_modules/sonner',()=>({toast:notices,Toaster:()=>null}));
type Sent = {id:string; duration:number; description?:string; action?:ReactElement<{children:string; onClick:()=>void}>};
function sent(kind:'info'|'success'|'warning'|'error'|'loading') {return (notices[kind] as ReturnType<typeof vi.fn>).mock.calls as [string,Sent][];}
type View = ReactElement<Record<string,unknown>>;
function elements(view:unknown):View[] {if (!isValidElement(view)) return [];const node = view as View;return [node,...Children.toArray(node.props.children as never).flatMap(elements)];}
function render(run:()=>unknown) {hooks.cursor = 0;hooks.effects = [];return run() as View;}
function button(view:View,label:string) {const found = elements(view).find(node=>node.type === Button && node.props.children === label);expect(found,label).toBeDefined();return found!;}
function click(node:View,extra:Record<string,unknown> = {}) {expect(node.props.disabled).not.toBe(true);(node.props.onClick as (event:unknown)=>void)({detail:1,...extra});}
beforeEach(()=>{
  vi.clearAllMocks();hooks.slots = [];hooks.cursor = 0;hooks.dir = 'ltr';vi.stubGlobal('window',{matchMedia:()=>({matches:false})});vi.stubGlobal('document',{documentElement:{}});vi.stubGlobal('getComputedStyle',()=>({getPropertyValue:()=> '120ms'}));
});
afterEach(()=>{clearToasts();vi.clearAllTimers();vi.useRealTimers();vi.unstubAllGlobals();});
describe('actual prototype component/controller paths, not catalogue metadata or a mounted DOM',()=>{
  it('passes actual usual/worst surface props into the named read/wide/four-sheet and menu/popup components',()=>{
    for (const locale of ['en','ar'] as const) for (const mode of ['demo','worst','empty','one','thousand'] as const) {
      const example = boardBoundary(mode,locale);
      for (const kind of ['dialog','wide','bottom','end','responsive','phone'] as const) {
        hooks.slots = [];const view = render(()=>SurfaceCases({mode,locale,copy:example.copy,initialSurface:kind}));
        const root = elements(view).find(node=>(node.type === Dialog || node.type === Sheet) && node.props.open === true)!;expect(root,kind).toBeDefined();
        const content = elements(root).find(node=>node.type === DialogContent || node.type === SheetContent)!;expect(content.props.title).toBe(example.title);expect(content.props.description).toBe(example.copy.surfaceBody);expect(content.props.closeLabel).toBe(example.copy.close);expect(elements(content).find(node=>typeof node.props.reopen === 'function')?.props.description).toBe(example.description);
        if (kind === 'dialog' || kind === 'wide') expect(content.props.size).toBe(kind === 'wide' ? 'wide' : 'read');else expect(content.props.form).toBe(kind);
      }
      hooks.slots = [];const popup = render(()=>PopupExample({copy:example.copy,initialOpen:true}));expect(popup.props.open).toBe(true);expect(elements(popup).find(node=>node.type === PopoverContent)?.props.label).toBe(example.copy.popupLabel);expect(elements(popup).some(node=>node.type === 'p' && node.props.children === example.copy.surfaceBody)).toBe(true);
      hooks.slots = [];const menu = render(()=>MenuExample({copy:example.copy,initialOpen:true}));expect(menu.props.open).toBe(true);expect(elements(menu).find(node=>node.type === DropdownMenuContent)?.props.label).toBe(example.copy.menuLabel);expect(elements(menu).some(node=>node.type === DropdownMenuItem && node.props.disabled === true)).toBe(true);expect(elements(menu).some(node=>node.type === DropdownMenuItem && node.props.destructive === true)).toBe(true);expect(elements(menu).filter(node=>node.type === DropdownMenuRadioItem)).toHaveLength(3);
      (elements(menu).find(node=>node.type === DropdownMenuRadioGroup)!.props.onValueChange as (value:string)=>void)('deliver');const changed = render(()=>MenuExample({copy:example.copy,initialOpen:true}));expect(elements(changed).find(node=>node.type === DropdownMenuRadioGroup)?.props.value).toBe('deliver');
    }
  });
  it('the actual ScrollRegion attachment names a tab stop only for its overflowing axes',()=>{
    const flags = new Set<string>(), box = {scrollHeight:100,clientHeight:100,scrollWidth:100,clientWidth:100,tabIndex:9,toggleAttribute:(name:string,on:boolean)=>{if (on) flags.add(name);else flags.delete(name);}};
    const attach = (axis:'vertical'|'horizontal'|'both')=>{const view = render(()=>ScrollRegion({label:'Review content',axis,children:'Content'}));(view.props.ref as (node:unknown)=>void)(box);};
    attach('both');expect(box.tabIndex).toBe(-1);expect(flags.size).toBe(0);box.scrollHeight = 500;attach('vertical');expect(box.tabIndex).toBe(0);expect(flags.has('data-overflow-y')).toBe(true);expect(flags.has('data-overflow-x')).toBe(false);
    box.scrollWidth = 300;attach('horizontal');expect(flags.has('data-overflow-y')).toBe(false);expect(flags.has('data-overflow-x')).toBe(true);attach('both');expect(flags.has('data-overflow-y')).toBe(true);expect(flags.has('data-overflow-x')).toBe(true);box.scrollHeight = 100;box.scrollWidth = 100;attach('both');expect(box.tabIndex).toBe(-1);expect(flags.size).toBe(0);
  });
  it('drives the real Select pending→failed→retry→shared-code path without a fabricated market answer',async()=>{
    const copy = boardBoundary('worst','ar').copy, gate = createDeliveryGate(), onValueChange = vi.fn();
    const props:SelectProps = {id:'review-select',label:copy.displayName,value:'kept',onValueChange,options:[{value:'kept',label:copy.primary}],messages:copy.select,loadGate:gate.wait};
    const draw = ()=>render(()=>Select(props));let view = draw();const trigger = elements(view).find(node=>node.type === Button && node.props.role === 'combobox')!;
    (trigger.props.onPointerDown as (event:unknown)=>void)({button:0,ctrlKey:false,preventDefault:vi.fn()});view = draw();expect(gate.current()).toBe('waiting');expect(elements(view).some(node=>node.props.role === 'status' && node.props.children === copy.select.loading)).toBe(true);
    gate.fail();await vi.waitFor(()=>expect(elements(draw()).find(node=>node.type === State && node.props.kind === 'error')).toBeDefined());view = draw();const failure = elements(view).find(node=>node.type === State && node.props.kind === 'error')!;expect(failure.props.title).toBe(copy.select.errorTitle);click(button(failure,copy.select.retry));expect(gate.current()).toBe('waiting');expect(elements(draw()).some(node=>node.props.role === 'status')).toBe(true);
    gate.release();await vi.waitFor(()=>expect(draw().type).toBe(SelectOptions));view = draw();expect(view.props.value).toBe('kept');expect(view.props.options).toBe(props.options);expect(onValueChange).not.toHaveBeenCalled();gate.dispose();
  });
  it('a focused closed Select keeps its own trigger when the options arrive, so its focus ring stays',async()=>{
    const copy = boardBoundary('worst','en').copy, gate = createDeliveryGate();
    const props:SelectProps = {id:'ring-select',label:copy.displayName,value:null,onValueChange:vi.fn(),options:[{value:'a',label:'Alpha'}],messages:copy.select,loadGate:gate.wait};
    const draw = ()=>render(()=>Select(props)), trigger = ()=>elements(draw()).find(node=>node.type === Button && node.props.role === 'combobox');
    (trigger()!.props.onFocus as (event:unknown)=>void)({currentTarget:{matches:()=>true}});expect(trigger()!.props['aria-busy']).toBe(true);
    gate.release();await vi.waitFor(()=>expect(draw().type === SelectOptions || trigger()!.props['aria-busy'] === undefined).toBe(true));
    expect(draw().type).not.toBe(SelectOptions);
    (trigger()!.props.onKeyDown as (event:unknown)=>void)({key:'Enter',preventDefault:vi.fn()});expect(draw().type).toBe(SelectOptions);expect(draw().props.engagement).toMatchObject({open:true,focus:true,input:'keyboard'});
    gate.dispose();
  });
  it('a Select clicked while its options load opens when they arrive, even as they focus their own trigger',async()=>{
    const copy = boardBoundary('worst','en').copy, gate = createDeliveryGate(), listeners = new Map<string,(event:unknown)=>void>();
    class Target {}
    vi.stubGlobal('Node',Target);vi.stubGlobal('window',{matchMedia:()=>({matches:false}),addEventListener:(type:string,listener:(event:unknown)=>void)=>{listeners.set(type,listener);},removeEventListener:vi.fn()});
    const props:SelectProps = {id:'cold-select',label:copy.displayName,value:null,onValueChange:vi.fn(),options:[{value:'a',label:'Alpha'}],messages:copy.select,loadGate:gate.wait};
    const draw = ()=>render(()=>Select(props)), trigger = ()=>elements(draw()).find(node=>node.type === Button && node.props.role === 'combobox')!;
    (trigger().props.onPointerDown as (event:unknown)=>void)({button:0,ctrlKey:false,preventDefault:vi.fn()});click(trigger());draw();for (const effect of hooks.effects) effect();
    expect([...listeners.keys()].sort()).toEqual(['focusin','pointerdown']);
    // The arriving options take focus while the loading-time listener is still attached.
    gate.release();await vi.waitFor(()=>expect(draw().type).toBe(SelectOptions));listeners.get('focusin')!({target:new Target()});
    expect(draw().type).toBe(SelectOptions);expect(draw().props.engagement).toMatchObject({open:true,focus:true,input:'pointer'});
    gate.dispose();
  });
  it('a Select left while its options load stays closed when they arrive',async()=>{
    const copy = boardBoundary('worst','en').copy, gate = createDeliveryGate(), listeners = new Map<string,(event:unknown)=>void>();
    class Target {}
    vi.stubGlobal('Node',Target);vi.stubGlobal('window',{matchMedia:()=>({matches:false}),addEventListener:(type:string,listener:(event:unknown)=>void)=>{listeners.set(type,listener);},removeEventListener:vi.fn()});
    const props:SelectProps = {id:'left-select',label:copy.displayName,value:null,onValueChange:vi.fn(),options:[{value:'a',label:'Alpha'}],messages:copy.select,loadGate:gate.wait};
    const draw = ()=>render(()=>Select(props)), trigger = ()=>elements(draw()).find(node=>node.type === Button && node.props.role === 'combobox')!;
    click(trigger());draw();for (const effect of hooks.effects) effect();listeners.get('pointerdown')!({target:new Target()});
    gate.release();await vi.waitFor(()=>expect(trigger().props['aria-busy']).toBeUndefined());expect(draw().type).not.toBe(SelectOptions);
    gate.dispose();
  });
  it('the real options component filters to its quiet empty face, focuses real options and chooses without inventing a result',()=>{
    const copy = boardBoundary('worst','en').copy, onValueChange = vi.fn(), props = {id:'options',label:copy.displayName,value:null,onValueChange,options:[{value:'a',label:'Alpha'},{value:'off',label:'Unavailable',disabled:true},{value:'b',label:'Beta'}],messages:copy.select,searchable:true,engagement:{open:true,focus:true,input:'keyboard' as const,edge:'first' as const}};
    const draw = ()=>render(()=>SelectOptions(props));let view = draw();const input = elements(view).find(node=>node.type === Input)!;
    (input.props.onValueChange as (value:string)=>void)('no match');view = draw();const empty = elements(view).find(node=>node.type === State)!;expect(empty.props.title).toBe(copy.select.emptyTitle);expect(empty.props.kind).toBeUndefined();expect(elements(view).some(node=>node.props.role === 'option')).toBe(false);
    (elements(view).find(node=>node.type === Input)!.props.onValueChange as (value:string)=>void)('Beta');view = draw();const option = elements(view).find(node=>node.props.role === 'option')!;click(option);expect(onValueChange).toHaveBeenCalledExactlyOnceWith('b');expect(elements(draw()).find(node=>node.type === Popover)?.props.open).toBe(false);
  });
  it('real options focus/roving paths skip disabled choices and follow RTL rather than just listing those state names',()=>{
    hooks.dir = 'rtl';const copy = boardBoundary('worst','ar').copy, props = {id:'options',label:copy.displayName,value:null,onValueChange:vi.fn(),options:[{value:'a',label:'Alpha'},{value:'off',label:'Unavailable',disabled:true},{value:'b',label:'Beta'}],messages:copy.select,engagement:{open:true,focus:true,input:'keyboard' as const,edge:'first' as const}};
    const view = render(()=>SelectOptions(props)), nodes = Array.from({length:3},()=>({focus:vi.fn(),scrollIntoView:vi.fn()}));const list = elements(view).find(node=>node.props.role === 'listbox')!;
    (list.props.ref as {current:unknown}).current = {querySelectorAll:()=>nodes};const content = elements(view).find(node=>node.type === PopoverContent)!;(content.props.onOpenAutoFocus as (event:unknown)=>void)({preventDefault:vi.fn()});expect(nodes[0].focus).toHaveBeenCalledOnce();
    const option = elements(view).find(node=>node.props.role === 'option')!;(option.props.onKeyDown as (event:unknown)=>void)({key:'ArrowRight',preventDefault:vi.fn()});expect(nodes[2].focus).toHaveBeenCalledOnce();expect(nodes[1].focus).not.toHaveBeenCalled();
  });
  it('all toast kinds and actual loading/completion/repeat actions receive their usual or worst payloads',()=>{
    for (const mode of ['demo','worst'] as const) {
      hooks.slots = [];const outlet = mountToastOutlet(), copy = boardBoundary(mode,'ar').copy, draw = ()=>render(()=>ToastCase({copy,locale:'ar',initialCount:boardBoundary(mode,'ar').count}));
      const titles = {info:copy.toastInfo,success:copy.toastSuccess,warning:copy.toastWarning,error:copy.toastError};
      for (const label of Object.values(titles)) click(button(draw(),label));
      for (const kind of ['info','success','warning','error'] as const) {const [[title,data]] = sent(kind);expect(title).toBe(titles[kind]);expect(data.description).toBe(copy.toastBody);expect(data.action?.props.children).toBe(copy.toastAction);data.action?.props.onClick();expect(notices.dismiss).not.toHaveBeenCalled();}
      click(button(draw(),copy.toastLoading));const [[loadingTitle,pending]] = notices.mock.calls as [string,Sent][];expect(notices.loading).not.toHaveBeenCalled();expect(loadingTitle).toBe(copy.toastLoading);expect(pending.duration).toBe(Infinity);
      click(button(draw(),copy.finishLoading));expect(sent('success').at(-1)).toEqual([copy.toastSuccess,expect.objectContaining({id:pending.id})]);expect(sent('success').at(-1)?.[1]).toHaveProperty('icon',undefined);
      const repeat = button(draw(),copy.repeatNotice);click(repeat);click(repeat);const repeats = sent('error').slice(1);
      expect(repeats).toHaveLength(2);expect(repeats[0][1].action).toBeUndefined();expect(repeats[1][1].id).toBe(repeats[0][1].id);expect(repeats[0][1].id).not.toBe(sent('error')[0][1].id);
      click(button(draw(),copy.clearToasts));expect(notices.dismiss).toHaveBeenCalledWith();
      outlet();clearToasts();vi.clearAllMocks();
    }
  });
  it('the real wide-dialog reopen path uses the exit token and never overwrites a newer surface choice',()=>{
    vi.useFakeTimers();const sample = boardBoundary('worst','en'), draw = ()=>render(()=>SurfaceCases({mode:'worst',locale:'en',copy:sample.copy,initialSurface:'wide'}));
    const modal = elements(draw()).filter(node=>node.type === Dialog), wide = modal.find(node=>node.props.open === true)!;expect(wide).toBeDefined();const body = elements(wide).find(node=>typeof node.props.reopen === 'function')!;(body.props.reopen as (event:unknown)=>void)({detail:1,currentTarget:{}});expect(elements(draw()).filter(node=>node.type === Dialog).every(node=>node.props.open === false)).toBe(true);vi.advanceTimersByTime(59);expect(elements(draw()).filter(node=>node.type === Dialog).every(node=>node.props.open === false)).toBe(true);vi.advanceTimersByTime(1);expect(elements(draw()).filter(node=>node.type === Dialog)[1].props.open).toBe(true);
    const again = elements(elements(draw()).filter(node=>node.type === Dialog)[1]).find(node=>typeof node.props.reopen === 'function')!;(again.props.reopen as (event:unknown)=>void)({detail:1,currentTarget:{}});(elements(draw()).filter(node=>node.type === Dialog)[0].props.onOpenChange as (open:boolean)=>void)(true);vi.runAllTimers();expect(elements(draw()).filter(node=>node.type === Dialog).map(node=>node.props.open)).toEqual([true,false]);
  });
});
