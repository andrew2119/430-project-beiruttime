import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/* The return memory: going back lands where the page was left. The recorder names every
 * history entry and notes where the content frame stood in it; Back, Forward and the
 * shared back control set that place again once the page can show it; a page reached
 * by a return fades in as one piece, and a move within a section leaves the header
 * still. Run here on a small stand-in for the browser's frame, history and animations,
 * so each step is read exactly; the real browser's timing is the browser specs' part. */

// Effects run as the component is called, so one call is one mount.
vi.mock('react', async () => {
  const real = await vi.importActual<typeof import('react')>('react');
  return { ...real, useEffect: (effect: () => void) => { effect(); }, useLayoutEffect: (effect: () => void) => { effect(); } };
});
vi.mock('next/navigation', () => ({ usePathname: () => location.pathname, useSearchParams: () => new URLSearchParams(location.search) }));

type Listener = (event: never) => void;
type Fired = Record<string, unknown>;

/** Something that hears events: the window, the document, or a part of the page. */
class Target {
  listeners = new Map<string, Set<Listener>>();
  addEventListener(type: string, listener: Listener) {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }
  removeEventListener(type: string, listener: Listener) { this.listeners.get(type)?.delete(listener); }
  fire(type: string, event: Fired | object = {}) {
    const plain = Object.getPrototypeOf(event) === Object.prototype;
    const shown = plain ? { type, target: this, ...event, currentTarget: this } : event;
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(shown as never);
  }
}

/** A part of the page, with just what the memory reads of one. */
class Part extends Target {
  parentElement: Part | null = null;
  children: Part[] = [];
  attrs = new Map<string, string>();
  animations: Played[] = [];
  text = '';
  scrollTop = 0;
  scrollHeight = 0;
  clientHeight = 0;
  constructor(public tag: string, attrs: Record<string, string> = {}, ...kids: Array<Part | string>) {
    super();
    for (const [name, value] of Object.entries(attrs)) this.attrs.set(name, value);
    this.append(...kids);
  }
  append(...kids: Array<Part | string>) {
    for (const kid of kids) {
      if (typeof kid === 'string') this.text += kid;
      else { kid.parentElement = this; this.children.push(kid); }
    }
    return this;
  }
  remove() {
    const parent = this.parentElement;
    if (parent) parent.children = parent.children.filter((kid) => kid !== this);
    this.parentElement = null;
  }
  get textContent(): string { return this.text + this.children.map((kid) => kid.textContent).join(''); }
  get dataset() {
    const data: Record<string, string> = {};
    for (const [name, value] of this.attrs) if (name.startsWith('data-')) data[name.slice(5).replace(/-(\w)/g, (_, c: string) => c.toUpperCase())] = value;
    return data;
  }
  getAttribute(name: string) { return this.attrs.get(name) ?? null; }
  setAttribute(name: string, value: string) { this.attrs.set(name, String(value)); }
  removeAttribute(name: string) { this.attrs.delete(name); }
  hasAttribute(name: string) { return this.attrs.has(name); }
  matches(selector: string) { return selector.split(',').some((one) => matchesOne(this, one.trim())); }
  closest(selector: string) {
    if (this.matches(selector)) return this;
    for (let part = this.parentElement; part; part = part.parentElement) if (part.matches(selector)) return part;
    return null;
  }
  *within(): Generator<Part> { for (const kid of this.children) { yield kid; yield* kid.within(); } }
  querySelectorAll(selector: string) { return [...this.within()].filter((part) => part.matches(selector)); }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
  getAnimations(options?: { subtree?: boolean }) {
    return options?.subtree ? [this, ...this.within()].flatMap((part) => part.animations) : this.animations;
  }
}
class Anchor extends Part {}

/** The selectors the memory uses: a tag, an id, a class, an attribute, and `:not(tag)`. */
function matchesOne(part: Part, selector: string) {
  const found = selector.match(/^(\w+)?(?:#([\w-]+))?(?:\.([\w-]+))?(?:\[([\w-]+)(?:="([^"]*)")?\])?(?::not\((\w+)\))?$/);
  if (!found) throw new Error(`The stand-in does not read ${selector}`);
  const [, tag, id, name, attr, value, not] = found;
  if (tag && part.tag !== tag) return false;
  if (id && part.attrs.get('id') !== id) return false;
  if (name && !(part.attrs.get('class') ?? '').split(' ').includes(name)) return false;
  if (attr && (!part.attrs.has(attr) || (value !== undefined && part.attrs.get(attr) !== value))) return false;
  return !(not && part.tag === not);
}

/** An animation running on a part: a stylesheet's own, or one a script started. */
class Played {
  finished = false;
  effect: { target: Part; getComputedTiming: () => { endTime: number } };
  constructor(target: Part, endTime: number) {
    this.effect = { target, getComputedTiming: () => ({ endTime }) };
    target.animations.push(this);
  }
  finish() { this.finished = true; }
}
class StyleAnimation extends Played {}
const plays = (target: Part, endTime = 300) => new StyleAnimation(target, endTime);
/** A stand-in part, handed to the memory where it takes a page element. */
const el = (part: Part) => part as unknown as HTMLElement;

class Key { constructor(public type: string) {} }

let win: Target;
let doc: Target & { documentElement: { dataset: Record<string, string> }; visibilityState: string; querySelector: (selector: string) => Part | null };
let frame: Part;
let reduced = false;
let frames = new Map<number, () => void>();
let frameId = 0;
let watcher: { added: (nodes: Part[]) => void } | null = null;

/** The browser's history: entries with their state, and the address shown. */
function makeHistory() {
  const entries: Array<{ state: unknown; url: string }> = [{ state: null, url: address() }];
  let at = 0;
  const go = (url: string) => {
    const next = new URL(url, 'https://bt.test');
    Object.assign(location, { href: next.href, pathname: next.pathname, search: next.search });
  };
  const resolve = (url?: string | URL | null) => (url == null ? entries[at].url : address(new URL(url, location.href)));
  return {
    get state() { return entries[at].state; },
    get length() { return entries.length; },
    pushState(state: unknown, _unused: string, url?: string | URL | null) {
      entries.splice(at + 1);
      entries.push({ state, url: resolve(url) });
      at += 1;
      go(entries[at].url);
    },
    replaceState(state: unknown, _unused: string, url?: string | URL | null) {
      entries[at] = { state, url: resolve(url) };
      go(entries[at].url);
    },
    back() {
      at -= 1;
      go(entries[at].url);
      win.fire('popstate');
    },
  };
}
const address = (url: { pathname: string; search: string } = location) => url.pathname + url.search;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  win = new Target();
  frame = new Part('main', { id: 'main-content' });
  Object.assign(frame, { scrollHeight: 6000, clientHeight: 800 });
  const page = new Part('html', {}, new Part('body', {}, frame));
  doc = Object.assign(new Target(), { documentElement: { dataset: {} as Record<string, string> }, visibilityState: 'visible', querySelector: (selector: string) => page.querySelector(selector) });
  reduced = false;
  frames = new Map();
  frameId = 0;
  watcher = null;
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('location', { href: 'https://bt.test/en/watches', pathname: '/en/watches', search: '' });
  vi.stubGlobal('history', makeHistory());
  vi.stubGlobal('document', doc);
  vi.stubGlobal('addEventListener', win.addEventListener.bind(win));
  vi.stubGlobal('removeEventListener', win.removeEventListener.bind(win));
  vi.stubGlobal('matchMedia', () => ({ matches: reduced }));
  vi.stubGlobal('requestAnimationFrame', (step: () => void) => { frames.set(++frameId, step); return frameId; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id); });
  vi.stubGlobal('MutationObserver', class {
    constructor(private heard: (records: Array<{ addedNodes: Part[] }>) => void) {}
    observe() { watcher = { added: (nodes) => this.heard([{ addedNodes: nodes }]) }; }
    disconnect() { watcher = null; }
    takeRecords() { return []; }
  });
  vi.stubGlobal('HTMLElement', Part);
  vi.stubGlobal('Element', Part);
  vi.stubGlobal('HTMLAnchorElement', Anchor);
  vi.stubGlobal('CSSAnimation', StyleAnimation);
  vi.stubGlobal('KeyboardEvent', Key);
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

/** The frames the browser draws next, one by one, after the work queued for this task. */
async function drawFrames(count = 4) {
  await Promise.resolve();
  for (let drawn = 0; drawn < count; drawn += 1) {
    const due = [...frames.values()];
    frames.clear();
    for (const step of due) step();
  }
}

/** Load the shell's recorder and memory on `path`, as the first page of the document. */
async function boot(path = '/en/watches') {
  history.replaceState(null, '', path);
  const recorder = await import('../shell/foundation/return-recorder');
  const memory = await import('../shell/foundation/return-memory');
  recorder.ReturnRecorder();
  memory.ReturnMemory();
  /** A link to `href`: the router writes the entry, then the route commits. */
  const open = (href: string, state: unknown = null) => {
    history.pushState(state, '', href);
    memory.arrive();
  };
  const router = { push: vi.fn((href: string) => open(href)) };
  /** The browser's own Back: the router draws the entry history steps to. */
  const back = () => {
    history.back();
    memory.arrive();
  };
  return { recorder, memory, open, router, back };
}
/** The person scrolls the frame to `top`. */
const scrollTo = (top: number) => {
  frame.scrollTop = top;
  frame.fire('scroll');
};
const stamp = () => (history.state as { btEntry?: { k: string; b: string | null } } | null)?.btEntry;
/** A press on the page, as the window hears it ahead of every page handler. */
const press = (target: Part, init: Fired = {}) => win.fire('click', { target, button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...init });
const backControl = (href: string, kind = 'return') => new Anchor('a', { href, 'data-arrive': kind }, 'Watches');
const arrivalMark = () => doc.documentElement.dataset.arrival;

describe('the recorder', () => {
  it('names the first entry, and each new one with the entry it was opened from', async () => {
    const { open } = await boot();
    const first = stamp();
    expect(first).toEqual({ k: expect.any(String), b: null });
    open('/en/watches/omega-seamaster');
    expect(stamp()).toEqual({ k: expect.any(String), b: first!.k });
    expect(stamp()!.k).not.toBe(first!.k);
  });

  it('keeps an entry\'s name through a replace, and every other writer\'s fields as they were', async () => {
    const { open } = await boot();
    open('/en/watches/omega-seamaster');
    const named = stamp();
    history.replaceState({ tree: 'route-tree', ready: true }, '', '/en/watches/omega-seamaster?photo=2');
    expect(history.state).toEqual({ tree: 'route-tree', ready: true, btEntry: named });
    history.pushState({ tree: 'next-tree' }, '', '/en/sellers');
    expect(history.state).toEqual({ tree: 'next-tree', btEntry: { k: expect.any(String), b: named!.k } });
  });

  it('notes the frame\'s place for its entry, in memory only, and forgets every place when who is signed in changes', async () => {
    const { recorder, open } = await boot();
    scrollTo(1200);
    open('/en/watches/omega-seamaster');
    expect([...recorder.readVisits().values()].map(({ h, t }) => [h, t])).toEqual([['/en/watches', 1200]]);
    win.fire('bt:access-change');
    expect(recorder.readVisits().size).toBe(0);
  });
});

describe('going back', () => {
  it('steps back through history when the entry before is the destination, and lands at its place', async () => {
    const { memory, open, router } = await boot();
    scrollTo(1200);
    open('/en/watches/omega-seamaster');
    expect(frame.scrollTop).toBe(0);
    const step = vi.spyOn(history, 'back');
    memory.goBack(router, { href: '/en/watches' });
    memory.arrive();
    expect(step).toHaveBeenCalledOnce();
    expect(router.push).not.toHaveBeenCalled();
    expect(location.pathname).toBe('/en/watches');
    await drawFrames();
    expect(frame.scrollTop).toBe(1200);
  });

  it('counts a section\'s own tabs as the destination when it is nested', async () => {
    const { memory, open, router } = await boot('/en/settings/notifications');
    open('/en/sellers/atelier-hamra');
    const step = vi.spyOn(history, 'back');
    memory.goBack(router, { href: '/en/settings', nested: true });
    expect(step).toHaveBeenCalledOnce();
    expect(router.push).not.toHaveBeenCalled();
  });

  it('otherwise opens the destination\'s last-used address, filters included, at the place it was left', async () => {
    const { memory, open, router } = await boot('/en/watches?brand=omega');
    scrollTo(900);
    open('/en/watches/omega-seamaster');
    open('/en/sellers/atelier-hamra');
    const step = vi.spyOn(history, 'back');
    memory.goBack(router, { href: '/en/watches' });
    expect(step).not.toHaveBeenCalled();
    expect(router.push).toHaveBeenCalledWith('/en/watches?brand=omega', { scroll: false });
    await drawFrames();
    expect(frame.scrollTop).toBe(900);
  });

  it('opens a destination never visited at its own address and top', async () => {
    const { memory, open, router } = await boot('/en/watches/omega-seamaster');
    open('/en/watches/omega-seamaster?photo=2');
    memory.goBack(router, { href: '/en/sellers' });
    expect(router.push).toHaveBeenCalledWith('/en/sellers', { scroll: false });
    await drawFrames();
    expect(frame.scrollTop).toBe(0);
  });

  it('opens the destination plainly once the places were forgotten', async () => {
    const { memory, open, router } = await boot();
    scrollTo(1200);
    open('/en/watches/omega-seamaster');
    open('/en/sellers/atelier-hamra');
    win.fire('bt:access-change');
    memory.goBack(router, { href: '/en/watches' });
    expect(router.push).toHaveBeenCalledWith('/en/watches', { scroll: false });
    await drawFrames();
    expect(frame.scrollTop).toBe(0);
  });
});

describe('setting the place again', () => {
  it('waits while the page is still loading, and sets it once the page shows', async () => {
    const { open, back } = await boot();
    scrollTo(1200);
    open('/en/watches/omega-seamaster');
    const waiting = new Part('div', { class: 'bt-skeleton' });
    frame.append(waiting);
    back();
    await drawFrames();
    expect(frame.scrollTop).toBe(0);
    waiting.remove();
    await drawFrames();
    expect(frame.scrollTop).toBe(1200);
  });

  it('waits until the page is tall enough for the place', async () => {
    const { open, back } = await boot();
    scrollTo(1200);
    open('/en/watches/omega-seamaster');
    frame.scrollHeight = 1000;
    back();
    await drawFrames();
    expect(frame.scrollTop).toBe(0);
    frame.scrollHeight = 6000;
    await drawFrames();
    expect(frame.scrollTop).toBe(1200);
  });

  it('leaves a page that is not ready within the bound where it is, instead of jumping late', async () => {
    const { memory, open, back } = await boot();
    scrollTo(1200);
    open('/en/watches/omega-seamaster');
    frame.scrollHeight = 1000;
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    back();
    await drawFrames();
    now = memory.RESTORE_BOUND + 1;
    await drawFrames(1);
    frame.scrollHeight = 6000;
    await drawFrames();
    expect(frame.scrollTop).toBe(0);
  });

  it('gives way to the person\'s own move', async () => {
    const { open, back } = await boot();
    scrollTo(1200);
    open('/en/watches/omega-seamaster');
    frame.scrollHeight = 1000;
    back();
    win.fire('wheel');
    frame.scrollHeight = 6000;
    await drawFrames();
    expect(frame.scrollTop).toBe(0);
  });

  it('leaves the page where it stands while a window opens over it with its own address', async () => {
    const { open } = await boot();
    scrollTo(1200);
    open('/en/watches/omega-seamaster/photos', { btWindow: true });
    expect(frame.scrollTop).toBe(1200);
  });

  it('keeps a list that scrolls in its own box and is named to keep its place', async () => {
    const { open, back } = await boot();
    const list = new Part('ul', { 'data-bt-keep-place': 'messages' });
    Object.assign(list, { scrollHeight: 3000, clientHeight: 500 });
    frame.append(list);
    list.scrollTop = 640;
    scrollTo(300);
    open('/en/watches/omega-seamaster');
    list.scrollTop = 0;
    frame.scrollTop = 0;
    back();
    await drawFrames();
    expect([frame.scrollTop, list.scrollTop]).toEqual([300, 640]);
  });
});

describe('the arrival mark', () => {
  it('marks a return from the back control, holds while the page loads, and clears once it has arrived', async () => {
    const { memory, open, router } = await boot();
    open('/en/watches/omega-seamaster');
    const control = backControl('/en/watches');
    press(control);
    expect(arrivalMark()).toBe('return');
    const waiting = new Part('div', { 'aria-busy': 'true' });
    frame.append(waiting);
    memory.goBack(router, { href: '/en/watches' });
    memory.arrive();
    await drawFrames();
    expect(arrivalMark()).toBe('return');
    waiting.remove();
    await drawFrames();
    expect(arrivalMark()).toBeUndefined();
  });

  it('marks the browser\'s own Back as a return', async () => {
    const { open } = await boot();
    open('/en/watches/omega-seamaster');
    history.back();
    expect(arrivalMark()).toBe('return');
  });

  it('marks a move within a section as reached within it', async () => {
    await boot('/en/settings/account');
    press(backControl('/en/settings/notifications', 'within'));
    expect(arrivalMark()).toBe('within');
  });

  it('leaves the page as it is for a link opened elsewhere, and a key press never arms one', async () => {
    await boot();
    press(backControl('/en/watches'), { metaKey: true });
    expect(arrivalMark()).toBeUndefined();
    press(backControl('/en/watches'), { button: 1 });
    expect(arrivalMark()).toBeUndefined();
    press(backControl('/en/watches'));
    win.fire('keydown', new Key('keydown'));
    expect(arrivalMark()).toBeUndefined();
  });

  it('plays a part that enters the frame under the mark as the page was reached', async () => {
    await boot();
    press(backControl('/en/watches'));
    const list = new Part('section', {}, 'Watches you follow');
    const rise = plays(list);
    watcher!.added([list]);
    expect(rise.finished).toBe(true);
    expect(list.hasAttribute('data-bt-return')).toBe(true);
  });

  it('tells a page whether its entry was reached by a return', async () => {
    const { memory, open, router } = await boot();
    expect(await memory.arrivedByReturn()).toBe(false);
    open('/en/watches/omega-seamaster');
    expect(await memory.arrivedByReturn()).toBe(false);
    memory.goBack(router, { href: '/en/watches' });
    memory.arrive();
    expect(await memory.arrivedByReturn()).toBe(true);
  });

  it('answers no for an entry the recorder never named', async () => {
    const memory = await import('../shell/foundation/return-memory');
    expect(await memory.arrivedByReturn()).toBe(false);
  });
});

describe('a part arriving', () => {
  it('on a return, finishes its own entry motions and fades in as one piece, once', async () => {
    const { arriveAs } = await import('../shell/foundation/return-memory');
    const header = new Part('header', { class: 'bt-header-panel' });
    const body = new Part('div', {}, 'Every watch you follow');
    const page = new Part('section', {}, header, body);
    const rise = plays(header);
    const slide = plays(body);
    const spinning = plays(body, Infinity);
    const scripted = new Played(body, 300);
    arriveAs(el(page), 'return');
    expect([rise.finished, slide.finished]).toEqual([true, true]);
    expect([spinning.finished, scripted.finished]).toEqual([false, false]);
    expect(page.hasAttribute('data-bt-return')).toBe(true);
    page.fire('animationend', { target: body });
    expect(page.hasAttribute('data-bt-return')).toBe(true);
    page.fire('animationend');
    expect(page.hasAttribute('data-bt-return')).toBe(false);
  });

  it('within a section, finishes only the header\'s own entry and adds no fade', async () => {
    const { arriveAs } = await import('../shell/foundation/return-memory');
    const header = new Part('header', { class: 'bt-header-panel' }, new Part('h1', {}, 'Settings'));
    const body = new Part('div', {}, 'Notifications');
    const page = new Part('section', {}, header, body);
    const rise = plays(header.children[0]);
    const slide = plays(body);
    arriveAs(el(page), 'within');
    expect([rise.finished, slide.finished]).toEqual([true, false]);
    expect(page.hasAttribute('data-bt-return')).toBe(false);
  });

  it('shows a loading frame or a frame of placeholders at once, with no fade', async () => {
    const { arriveAs } = await import('../shell/foundation/return-memory');
    const busy = new Part('section', { 'aria-busy': 'true' }, 'Loading watches');
    const placeholders = new Part('section', {}, new Part('span', { class: 'bt-skeleton' }), new Part('span', { class: 'bt-skeleton' }));
    const worded = new Part('section', {}, new Part('h2', {}, 'Recently viewed'), new Part('span', { class: 'bt-skeleton' }));
    for (const part of [busy, placeholders, worded]) arriveAs(el(part), 'return');
    expect([busy, placeholders, worded].map((part) => part.hasAttribute('data-bt-return'))).toEqual([false, false, true]);
  });

  it('lets a part that enters inside a fading piece move with it, not fade again', async () => {
    const { arriveAs } = await import('../shell/foundation/return-memory');
    const page = new Part('section', {}, 'Watches');
    arriveAs(el(page), 'return');
    const late = new Part('ul', {}, 'Omega Seamaster');
    page.append(late);
    arriveAs(el(late), 'return');
    expect(late.hasAttribute('data-bt-return')).toBe(false);
  });

  it('adds no fade when the person asks for less motion, and still finishes the entry motions', async () => {
    const { arriveAs } = await import('../shell/foundation/return-memory');
    reduced = true;
    const page = new Part('section', {}, 'Watches');
    const rise = plays(page);
    arriveAs(el(page), 'return');
    expect(rise.finished).toBe(true);
    expect(page.hasAttribute('data-bt-return')).toBe(false);
  });
});

describe('a window over the page', () => {
  it('is known by its entry\'s mark', async () => {
    const { isWindowEntry, WINDOW_ENTRY } = await import('../shell/foundation/window-entry');
    expect(WINDOW_ENTRY).toBe('btWindow');
    expect(isWindowEntry({ btWindow: true })).toBe(true);
    expect(isWindowEntry({ tree: 'route-tree' })).toBe(false);
    expect(isWindowEntry(null)).toBe(false);
    history.pushState({ btWindow: true }, '', '/en/watches/omega-seamaster/photos');
    expect(isWindowEntry()).toBe(true);
  });
});
