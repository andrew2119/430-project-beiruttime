import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createElement, isValidElement, type ComponentProps, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as Primitive from '../../packages/ui/node_modules/@radix-ui/react-dialog';
import { lockSurfaceScroll } from '../../packages/ui/src/foundation/surface-scroll';
import { shouldRestoreSurfaceFocus } from '../../packages/ui/src/foundation/surface-focus';
import { attachToastReach } from '../../packages/ui/src/foundation/toast-reach';
import { reserveToastSpace, stackReserve } from '../../packages/ui/src/foundation/toast-room';
import { keepToastPress } from '../../packages/ui/src/foundation/surface-context';
import { clearToasts, mountToastOutlet, toast } from '../../packages/ui/src/foundation/toast-store';
import { Button } from '../../packages/ui/src/foundation/button';
import { DISMISS_DISTANCE, DISMISS_VELOCITY, inverseRubberBand, rubberBand, shouldDismiss } from '../../packages/ui/src/foundation/drag-math';
import { closeWindowAddress, isWindowEntry, openWindowAddress } from '../../packages/ui/src/foundation/dialog';
import { createConfirmQuestions } from '../../packages/ui/src/foundation/confirm';
import { POPOVER_SHEET_PHONE } from '../../packages/ui/src/foundation/popover-sheet';
import { toast as olderToast } from '../../packages/ui/src/toaster';

const notices = vi.hoisted(()=>Object.assign(vi.fn(),{info:vi.fn(),success:vi.fn(),warning:vi.fn(),error:vi.fn(),loading:vi.fn(),dismiss:vi.fn()}));
// The ui package resolves the library from its own folder.
vi.mock('../../packages/ui/node_modules/sonner',()=>({toast:notices,Toaster:()=>null}));
const css = readFileSync(new URL('../styles/bt-components.css',import.meta.url),'utf8');
const tokens = readFileSync(new URL('../styles/tokens.css',import.meta.url),'utf8');

class Part extends EventTarget {
  parentElement:Part|null = null;
  dataset:Record<string,string> = {};
  isConnected = true;
  toast = false;
  dialog = false;
  notices:Part[] = [];
  top = 0;
  scrollHeight = 100;
  clientHeight = 100;
  scrollTop = 0;
  clientWidth = 800;
  overflowY = 'visible';
  basePadding = '8px';
  style = {overflow:'',paddingInlineEnd:'',paddingBlockEnd:''};
  contains(target:Part):boolean {return target === this || Boolean(target.parentElement && this.contains(target.parentElement));}
  closest(selector:string):Part|null {
    if (selector.includes('data-bt-toast-region') && this.toast) return this;
    if (selector.includes('role="dialog"') && this.dialog) return this;
    return this.parentElement?.closest(selector) ?? null;
  }
  querySelector(selector:string) {return selector === '[data-sonner-toast]' ? this.notices[0] ?? null : null;}
  querySelectorAll() {return this.notices;}
  getBoundingClientRect() {return {top:this.top};}
  focus = vi.fn(()=>{doc.activeElement = this;emit('focusin',this);});
}
class Watch {
  static all:Watch[] = [];
  callback:()=>void;
  observe = vi.fn();
  disconnect = vi.fn();
  constructor(callback:()=>void) {this.callback = callback;Watch.all.push(this);}
}
type Win = EventTarget & {innerWidth:number; innerHeight:number; setTimeout:typeof setTimeout; clearTimeout:typeof clearTimeout; requestAnimationFrame:(run:()=>void)=>number; cancelAnimationFrame:(id:number)=>void};
let win:Win;
let doc:EventTarget & {body:Part; documentElement:Part; activeElement:Part|null; scrollingElement:Part|null};
class Key extends Event {
  altKey = false; code = ''; key = '';
  constructor(type:string,init:{altKey?:boolean; code?:string; key?:string; bubbles?:boolean} = {}) {super(type,init);Object.assign(this,{altKey:init.altKey ?? false,code:init.code ?? '',key:init.key ?? ''});}
}
let release:(()=>void)|undefined;
const element = (part:Part)=>part as unknown as HTMLElement;
function emit(type:string,target:Part|null,props:Record<string,unknown> = {}) {
  const event = new Event(type,{cancelable:true});
  Object.defineProperties(event,Object.fromEntries(Object.entries({target,...props}).map(([key,value])=>[key,{value}])));
  win.dispatchEvent(event);
  return event;
}
function sent(kind:keyof typeof notices) {return (notices[kind] as ReturnType<typeof vi.fn>).mock.calls as [string,{id:string; duration:number; description?:string; action?:ReactElement<{onClick:()=>void}>}][];}

beforeEach(()=>{
  vi.useFakeTimers();
  Watch.all = [];
  release = undefined;
  for (const call of [notices,notices.info,notices.success,notices.warning,notices.error,notices.loading,notices.dismiss]) call.mockClear();
  win = Object.assign(new EventTarget(),{innerWidth:820,innerHeight:900,setTimeout,clearTimeout,requestAnimationFrame:()=>1,cancelAnimationFrame:()=>{}});
  doc = Object.assign(new EventTarget(),{body:new Part(),documentElement:new Part(),activeElement:null,scrollingElement:null});
  doc.activeElement = doc.body;
  doc.scrollingElement = doc.documentElement;
  vi.stubGlobal('window',win);
  vi.stubGlobal('document',doc);
  vi.stubGlobal('Element',Part);
  vi.stubGlobal('HTMLElement',Part);
  vi.stubGlobal('MutationObserver',Watch);
  vi.stubGlobal('KeyboardEvent',Key);
  vi.stubGlobal('getComputedStyle',(part:Part)=>({paddingInlineEnd:'12px',paddingBlockEnd:part.style.paddingBlockEnd || part.basePadding,overflowY:part.overflowY}));
});
afterEach(()=>{
  release?.();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('window scroll and focus ownership',()=>{
  it('counts nested scroll owners and restores the exact inline values after the last close',()=>{
    doc.body.style.overflow = 'auto';
    doc.body.style.paddingInlineEnd = '3px';
    const first = lockSurfaceScroll(), second = lockSurfaceScroll();
    expect(doc.body.style.overflow).toBe('hidden');
    expect(doc.body.style.paddingInlineEnd).toBe('32px');
    first();
    first();
    expect(doc.body.style.overflow).toBe('hidden');
    second();
    expect(doc.body.style).toMatchObject({overflow:'auto',paddingInlineEnd:'3px'});
  });
  it('adds no padding when there is no scrollbar gap',()=>{
    win.innerWidth = 800;
    doc.body.style.paddingInlineEnd = '7px';
    release = lockSurfaceScroll();
    expect(doc.body.style.paddingInlineEnd).toBe('7px');
  });
  it('returns focus from the old panel or the body, never from a newer outside choice',()=>{
    const panel = new Part(), child = new Part(), outside = new Part();
    child.parentElement = panel;
    expect(shouldRestoreSurfaceFocus(element(child),element(panel))).toBe(true);
    expect(shouldRestoreSurfaceFocus(element(doc.body),null)).toBe(true);
    expect(shouldRestoreSurfaceFocus(element(outside),element(panel))).toBe(false);
  });
});

describe('a window has its own address',()=>{
  let entries:{state:unknown; href:string}[];
  beforeEach(()=>{
    entries = [{state:null,href:'https://bt.test/en/watches'}];
    const history = {
      get state() {return entries.at(-1)!.state;},
      pushState:vi.fn((state:unknown,_:string,href:string)=>{entries.push({state,href:new URL(href,entries.at(-1)!.href).href});}),
      replaceState:vi.fn((state:unknown,_:string,href:string)=>{entries[entries.length-1] = {state,href:new URL(href,entries.at(-1)!.href).href};}),
      back:vi.fn(()=>{entries.pop();}),
    };
    vi.stubGlobal('history',history);
    vi.stubGlobal('location',{get href() {return entries.at(-1)!.href;}});
  });
  it('writes one entry per opening, and Back is the way it closes',()=>{
    openWindowAddress('/en/watches/w-1');
    openWindowAddress('/en/watches/w-2');
    expect(entries).toHaveLength(2);
    expect(entries[1].href).toBe('https://bt.test/en/watches/w-2');
    expect(isWindowEntry()).toBe(true);
    closeWindowAddress('/en/watches');
    expect(history.back).toHaveBeenCalledOnce();
    expect(entries).toHaveLength(1);
    expect(isWindowEntry()).toBe(false);
  });
  it('a shared link replaces its own entry with the page under it on close',()=>{
    entries = [{state:{btWindow:'another-document'},href:'https://bt.test/en/watches/w-1'}];
    expect(isWindowEntry()).toBe(true);
    closeWindowAddress('/en/watches');
    expect(history.back).not.toHaveBeenCalled();
    expect(entries).toEqual([{state:null,href:'https://bt.test/en/watches'}]);
  });
});

describe('a window keeps its own role and id',()=>{
  const read = (path:string)=>readFileSync(new URL(`../../packages/ui/src/${path}`,import.meta.url),'utf8');
  const panel = (role:'dialog'|'alertdialog',id:string)=>renderToStaticMarkup(createElement(Primitive.Root,{open:true},
    createElement(Primitive.Trigger,{'aria-controls':id,children:'Open'} satisfies ComponentProps<typeof Primitive.Trigger>),
    createElement(Primitive.Content,{forceMount:true,'aria-describedby':undefined,role,id},createElement(Primitive.Title,null,'Edit name'))));
  it('a named role and id replace the library defaults on the window and its trigger',()=>{
    const markup = panel('alertdialog','bt-question');
    expect(markup).toContain('role="alertdialog"');
    expect(markup).toContain('id="bt-question"');
    expect(markup).toContain('aria-controls="bt-question"');
  });
  it('every window form is a dialog unless named, with the id its own trigger points at',()=>{
    const frame = read('foundation/dialog.tsx');
    expect(frame).toContain("<Primitive.Content forceMount ref={attach} role={role ?? 'dialog'} id={id ?? state.contentId} ");
    expect(frame).not.toMatch(/role=\{role\}|id=\{id\}/);
    for (const path of ['foundation/dialog.tsx','dialog.tsx']) expect(read(path)).toMatch(/<Primitive\.Trigger [^>]*aria-controls=\{state\.contentId\}/);
  });
});
describe('the confirm window answers every question once',()=>{
  const question = {title:'Withdraw this watch?',confirmLabel:'Withdraw',cancelLabel:'Keep it',destructive:true};
  it('resolves yes for confirm and no for cancel',async()=>{
    const show = vi.fn(), questions = createConfirmQuestions(show);
    const first = questions.ask(question);
    expect(show).toHaveBeenCalledWith(question);
    questions.answer(true);
    await expect(first).resolves.toBe(true);
    const second = questions.ask(question);
    questions.answer(false);
    await expect(second).resolves.toBe(false);
  });
  it('a newer question answers the older one with no, and leaving answers the last one with no',async()=>{
    const questions = createConfirmQuestions(()=>{});
    const older = questions.ask(question), newer = questions.ask({...question,title:'Cancel the order?'});
    await expect(older).resolves.toBe(false);
    questions.dispose();
    await expect(newer).resolves.toBe(false);
    questions.answer(true);
  });
});

describe('notices go through one outlet',()=>{
  it('queues calls made before the outlet, keeps the newest per id, and drops a dismissed one',()=>{
    toast.info('Draft saved',{id:'draft'});
    toast.info('Draft saved again',{id:'draft'});
    toast.warning('Gone',{id:'gone'});
    toast.dismiss('gone');
    expect(notices.info).not.toHaveBeenCalled();
    release = mountToastOutlet();
    expect(sent('info')).toEqual([['Draft saved again',expect.objectContaining({id:'draft',duration:5000})]]);
    expect(notices.warning).not.toHaveBeenCalled();
  });
  it('allows one outlet only, until it is released',()=>{
    const first = mountToastOutlet();
    expect(()=>mountToastOutlet()).toThrow();
    first();
    release = mountToastOutlet();
  });
  it('connects the outlet once its region is drawn, which the portal does a commit after the outlet mounts',()=>{
    // A first-render connection finds no region yet and would leave every notice queued.
    const outlet = readFileSync(new URL('../../packages/ui/src/foundation/toaster.tsx',import.meta.url),'utf8');
    expect(outlet).toContain('<div ref={drawRegion} className="bt-toast-outlet"');
    expect(outlet).toMatch(/useEffect\(\(\)=>\{\n\s*if \(!region\) return;\n\s*const release = mountToastOutlet\(\)/);
    expect(outlet).toContain('},[region,contentRef]);');
  });
  it('keeps one notice per repeated message and maps every kind',()=>{
    release = mountToastOutlet();
    const first = toast.error('Could not save',{description:'Try again'}), again = toast.error('Could not save',{description:'Try again'});
    expect(again).toBe(first);
    expect(sent('error').map(([,data])=>data.id)).toEqual([first,first]);
    toast.success('Saved');
    toast.warning('Almost full');
    toast('Plain');
    const loading = toast.loading('Uploading');
    expect(sent('success')[0][1].duration).toBe(5000);
    expect(sent('warning')).toHaveLength(1);
    expect(sent('info')).toHaveLength(1);
    expect(sent('loading')).toHaveLength(0);
    expect(notices.mock.calls).toEqual([['Uploading',expect.objectContaining({id:loading,duration:Infinity,icon:expect.anything()})]]);
    toast.success('Uploaded',{id:loading});
    expect(sent('success')[1][1].id).toBe(loading);
    expect(sent('success')[1][1]).toHaveProperty('icon',undefined);
  });
  it('rejects a lifetime that is negative or not a number',()=>{
    release = mountToastOutlet();
    expect(()=>toast('Bad',{durationMs:-1})).toThrow(RangeError);
    expect(()=>toast('Bad',{durationMs:Number.NaN})).toThrow(RangeError);
    expect(()=>toast('Kept',{durationMs:Infinity})).not.toThrow();
  });
  it('draws the action as the raised neutral small button and closes the notice once it ran',()=>{
    release = mountToastOutlet();
    const run = vi.fn<()=>void|boolean>(), id = toast('Listing withdrawn',{action:{label:'Undo',run}});
    const action = sent('info')[0][1].action!;
    expect(isValidElement(action)).toBe(true);
    expect(action.type).toBe(Button);
    expect(action.props).toMatchObject({raised:true,variant:'outline',size:'sm',className:'bt-toast-action',children:'Undo'});
    action.props.onClick();
    expect(run).toHaveBeenCalledOnce();
    expect(notices.dismiss).toHaveBeenCalledWith(id);
    run.mockReturnValue(false);
    notices.dismiss.mockClear();
    action.props.onClick();
    expect(notices.dismiss).not.toHaveBeenCalled();
  });
  it('carries the older call shape onto the same outlet',()=>{
    release = mountToastOutlet();
    const onClick = vi.fn(), id = olderToast('An update is ready',{duration:Infinity,action:{label:'Reload',onClick}});
    const [[title,data]] = sent('info');
    expect(title).toBe('An update is ready');
    expect(data.duration).toBe(Infinity);
    data.action!.props.onClick();
    expect(onClick).toHaveBeenCalledOnce();
    expect(notices.dismiss).toHaveBeenCalledWith(id);
    olderToast.dismiss(id);
    expect(notices.dismiss).toHaveBeenLastCalledWith(id);
  });
  it('clearing drops queued notices too',()=>{
    toast.info('Never shown');
    clearToasts();
    release = mountToastOutlet();
    expect(notices.info).not.toHaveBeenCalled();
  });
});

describe('Alt+T reaches the notices above a modal window',()=>{
  function setup() {
    const region = new Part(), notice = new Part(), field = new Part(), dialog = new Part();
    region.toast = true;
    region.notices = [notice];
    notice.parentElement = region;
    dialog.dialog = true;
    field.parentElement = dialog;
    doc.activeElement = field;
    const change = vi.fn(), reach = attachToastReach(()=>element(region),change);
    release = reach.dispose;
    const replays:Key[] = [];
    doc.addEventListener('keydown',event=>replays.push(event as Key));
    return {region,notice,field,change,reach,replays};
  }
  it('holds the shortcut until the bridge is open, then hands it on, and closes when focus never arrives',()=>{
    const {region,change,reach,replays} = setup();
    const press = emit('keydown',doc.activeElement,{altKey:true,code:'KeyT'});
    expect(press.defaultPrevented).toBe(true);
    expect(press.cancelBubble).toBe(true);
    expect(change).toHaveBeenLastCalledWith(true);
    expect(replays).toHaveLength(0);
    // Motion is the same for every input, so nothing is recorded on the stack.
    expect(region.dataset.btMotionInput).toBeUndefined();
    vi.runAllTimers();
    expect(change).toHaveBeenLastCalledWith(true);
    reach.enter();
    expect(replays).toHaveLength(1);
    expect(replays[0]).toMatchObject({altKey:true,code:'KeyT'});
    vi.runAllTimers();
    expect(change).toHaveBeenLastCalledWith(false);
    reach.enter();
    expect(replays).toHaveLength(1);
  });
  it('a second press while the bridge is open hands the shortcut on at once',()=>{
    const {reach,replays} = setup();
    emit('keydown',doc.activeElement,{altKey:true,code:'KeyT'});
    expect(replays).toHaveLength(0);
    emit('keydown',doc.activeElement,{altKey:true,code:'KeyT'});
    expect(replays).toHaveLength(1);
    reach.dispose();
  });
  it('does nothing while no notice is shown',()=>{
    const {region,change} = setup();
    region.notices = [];
    expect(emit('keydown',doc.activeElement,{altKey:true,code:'KeyT'}).defaultPrevented).toBe(false);
    expect(change).not.toHaveBeenCalled();
  });
  it('Escape returns to the field in the window without closing the window',()=>{
    const {notice,field,change,reach} = setup();
    emit('keydown',field,{altKey:true,code:'KeyT'});
    reach.enter();
    notice.focus();
    vi.runAllTimers();
    expect(change).toHaveBeenLastCalledWith(true);
    const escape = emit('keydown',notice,{key:'Escape'});
    expect(escape.defaultPrevented).toBe(true);
    vi.runAllTimers();
    expect(doc.activeElement).toBe(field);
    expect(change).toHaveBeenLastCalledWith(false);
  });
  it('returns focus to the field when the focused notice goes away',()=>{
    const {notice,field,reach} = setup();
    emit('keydown',field,{altKey:true,code:'KeyT'});
    reach.enter();
    notice.focus();
    doc.activeElement = doc.body;
    Watch.all[0].callback();
    expect(doc.activeElement).toBe(field);
  });
  it('a press on a notice keeps the field focused and never closes the window under it',()=>{
    const {region,notice,field,change} = setup();
    emit('pointerdown',notice);
    expect(region.dataset.btMotionInput).toBeUndefined();
    expect(emit('mousedown',notice).defaultPrevented).toBe(true);
    expect(doc.activeElement).toBe(field);
    expect(change).not.toHaveBeenCalled();
    const outside = {target:notice,preventDefault:vi.fn()};
    keepToastPress(outside);
    expect(outside.preventDefault).toHaveBeenCalledOnce();
  });
});

describe('the page keeps its last content clear of the notice stack',()=>{
  it('measures from the highest resting notice to the viewport foot',()=>{
    const region = new Part(), low = new Part(), high = new Part();
    low.top = 820;
    high.top = 790;
    region.notices = [low,high];
    expect(stackReserve(element(region),900)).toBe(110);
    region.notices = [];
    expect(stackReserve(element(region),900)).toBe(0);
  });
  it('pads only the caller content, never grows on repeat, and restores the exact value',()=>{
    const region = new Part(), content = new Part(), notice = new Part();
    notice.top = 840;
    region.notices = [notice];
    content.style.paddingBlockEnd = '10px';
    const room = reserveToastSpace(element(region),()=>element(content));
    room.measure();
    room.measure();
    expect(content.style.paddingBlockEnd).toBe('70px');
    room.dispose();
    expect(content.style.paddingBlockEnd).toBe('10px');
  });
  it('keeps a reader who is at the foot of the page at the foot',()=>{
    const region = new Part(), content = new Part(), notice = new Part();
    notice.top = 800;
    region.notices = [notice];
    content.overflowY = 'auto';
    content.scrollHeight = 500;
    content.clientHeight = 100;
    content.scrollTop = 400;
    const room = reserveToastSpace(element(region),()=>element(content));
    expect(content.scrollTop).toBe(500);
    room.dispose();
  });
});

describe('a dragged sheet follows the finger and closes on distance or speed',()=>{
  it('resists past the open edge and the resistance can be undone exactly',()=>{
    expect(rubberBand(0,400)).toBe(0);
    expect(rubberBand(100,400)).toBeLessThan(100);
    expect(rubberBand(10_000,400)).toBeLessThan(400);
    expect(inverseRubberBand(rubberBand(120,400),400)).toBeCloseTo(120,6);
  });
  it('closes at a quarter of its size or at 0.11 px per ms',()=>{
    expect(DISMISS_DISTANCE).toBe(0.25);
    expect(DISMISS_VELOCITY).toBe(0.11);
    expect(shouldDismiss(99,400,0)).toBe(false);
    expect(shouldDismiss(100,400,0)).toBe(true);
    expect(shouldDismiss(12,400,0.11)).toBe(true);
    expect(shouldDismiss(0,400,1)).toBe(false);
  });
});

describe('surface styles',()=>{
  it('sizes windows on the window scale over a 40% black scrim in every theme',()=>{
    expect(tokens).toContain('--bt-scrim: oklch(0% 0 0 / 40%);');
    expect(tokens).toContain('--bt-window-confirm: 28rem;');
    expect(tokens).toContain('--bt-window-form: 36rem;');
    expect(css).toContain('background: var(--bt-scrim);');
    for (const size of ['confirm','form','wide']) expect(css).toContain(`[data-size="${size}"]`);
  });
  it('keeps every surface opaque, with no backdrop blur to fall back from',()=>{
    expect(css).not.toMatch(/backdrop-filter/);
    expect(css).toContain('background: var(--bt-popover);');
  });
  it('draws the grab handle on a bottom sheet only, never on a side drawer or a window',()=>{
    const frame = readFileSync(new URL('../../packages/ui/src/foundation/dialog.tsx',import.meta.url),'utf8');
    expect(frame).toContain(`{form && form !== 'end' && <span className="bt-sheet-handle"`);
    const hidden = ':where(.bt-surface-panel[data-form="responsive"], .bt-surface-panel[data-form="phone"]) > :where(.bt-sheet-handle) { display: none; }';
    const shown = ':where(.bt-surface-panel[data-form="responsive"], .bt-surface-panel[data-form="phone"]) > :where(.bt-sheet-handle) { display: block; }';
    const phone = css.indexOf('@media (max-width: 640px) {\n    :where(.bt-surface-stage[data-form="responsive"]');
    expect(css.indexOf(hidden)).toBeGreaterThan(-1);
    expect(phone).toBeGreaterThan(css.indexOf(hidden));
    expect(css.indexOf(shown)).toBeGreaterThan(phone);
  });
  it('turns a pop-up into a bottom sheet at 640px and under',()=>{
    expect(POPOVER_SHEET_PHONE).toBe('(max-width: 640px)');
    expect(css).toContain(':where(.bt-surface-panel.bt-popover-sheet)');
  });
  it('the notice close X shows its hover only for a fine pointer, and the action keeps its own button look',()=>{
    const hover = css.indexOf('@media (hover: hover) and (pointer: fine) {\n  .bt-toast-outlet');
    expect(hover).toBeGreaterThan(-1);
    expect(css.slice(hover,hover + 400)).toContain('[data-close-button]:hover');
    expect(css).toContain('.bt-toast-outlet [data-sonner-toast] .bt-toast-action');
    expect(css).not.toContain('.bt-toast-card');
  });
});
