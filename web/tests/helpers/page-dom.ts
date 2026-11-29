/**
 * A small document for the page engine's tests: elements with attributes, a tree,
 * the few selectors the engine asks for, and the observers it uses, driven by hand.
 * The test run has no browser document, so this stands in for one.
 */
import { vi } from 'vitest';

const SIMPLE = /^([a-z]*)(?:\[([a-z-]+)(?:="([^"]*)")?\])?$/;
function matchesOne(el: PageElement, selector: string) {
  const parts = selector.trim().match(SIMPLE);
  if (!parts) throw new Error(`The test document cannot match ${selector}`);
  const [, tag, attr, value] = parts;
  if (tag && el.tag !== tag) return false;
  if (!attr) return !!tag;
  return el.attrs.has(attr) && (value === undefined || el.attrs.get(attr) === value);
}
const matches = (el: PageElement, selector: string) => selector.split(',').some(part => matchesOne(el, part));

export class PageElement extends EventTarget {
  attrs = new Map<string, string>();
  children: PageElement[] = [];
  parent: PageElement | null = null;
  owner: PageDocument;
  constructor(owner: PageDocument, readonly tag: string, attrs: Record<string, string> = {}) {
    super();
    this.owner = owner;
    for (const [name, value] of Object.entries(attrs)) this.attrs.set(name, value);
  }
  get isConnected(): boolean {
    return this === this.owner.body || !!this.parent?.isConnected;
  }
  getAttribute(name: string) {return this.attrs.get(name) ?? null;}
  hasAttribute(name: string) {return this.attrs.has(name);}
  setAttribute(name: string, value: string) {
    this.attrs.set(name, value);
    this.owner.changed(this, {type: 'attributes', target: this, attributeName: name, addedNodes: []});
  }
  removeAttribute(name: string) {
    this.attrs.delete(name);
    this.owner.changed(this, {type: 'attributes', target: this, attributeName: name, addedNodes: []});
  }
  append(...els: PageElement[]) {
    for (const el of els) {
      el.remove();
      el.parent = this;
      this.children.push(el);
    }
    this.owner.changed(this, {type: 'childList', target: this, addedNodes: els});
    return this;
  }
  remove() {
    if (!this.parent) return;
    const parent = this.parent;
    parent.children = parent.children.filter(child => child !== this);
    this.parent = null;
    this.owner.changed(parent, {type: 'childList', target: parent, addedNodes: []});
  }
  contains(node: unknown): boolean {
    return node === this || this.children.some(child => child.contains(node));
  }
  closest(selector: string): PageElement | null {
    return matches(this, selector) ? this : this.parent?.closest(selector) ?? null;
  }
  querySelectorAll(selector: string): PageElement[] {
    return this.children.flatMap(child => [...(matches(child, selector) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  querySelector(selector: string): PageElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

type Record_ = {type: string; target: PageElement; attributeName?: string; addedNodes: PageElement[]};
type Watcher = {root: PageElement; run: (records: Record_[]) => void; live: boolean};

export class PageDocument extends EventTarget {
  hidden = false;
  readyState = 'complete';
  location = {pathname: '/en', search: ''};
  activeElement: PageElement | null = null;
  hovered: PageElement[] = [];
  body: PageElement;
  defaultView = Object.assign(new EventTarget(), {navigator: {onLine: true, connection: {saveData: false, effectiveType: '4g'}}});
  watchers: Watcher[] = [];
  constructor() {
    super();
    this.body = new PageElement(this, 'body');
  }
  get visibilityState() {return this.hidden ? 'hidden' : 'visible';}
  querySelectorAll(selector: string) {
    if (selector === ':hover') return this.hovered;
    return [...(matches(this.body, selector) ? [this.body] : []), ...this.body.querySelectorAll(selector)];
  }
  /** Mutation records reach every watcher whose root holds the change, as the browser's do. */
  changed(where: PageElement, record: Record_) {
    for (const watcher of this.watchers) if (watcher.live && watcher.root.contains(where)) watcher.run([record]);
  }
  /** An element with children, built from a tag, its attributes and its children. */
  el(tag: string, attrs: Record<string, string> = {}, ...children: PageElement[]) {
    return new PageElement(this, tag, attrs).append(...children);
  }
  link(href: string, attrs: Record<string, string> = {}) {
    return this.el('a', {href, ...attrs});
  }
  /** Moves the address, as a page change does. */
  go(address: string) {
    const url = new URL(address, 'https://beirut-time.invalid');
    this.location = {pathname: url.pathname, search: url.search};
  }
  hide(hidden = true) {
    this.hidden = hidden;
    this.dispatchEvent(new Event('visibilitychange'));
  }
}

export type PageObservers = {
  /** Reports elements entering or leaving view. */
  view: (els: PageElement[], inView?: boolean) => void;
  observed: Set<PageElement>;
};

/** Puts the stand-ins in place of the browser's globals; the returned handle drives the
 * visibility observer by hand. Pass `{intersection: false}` for a browser without one. */
export function installPageDom(doc: PageDocument, {intersection = true, mutation = true}: {intersection?: boolean; mutation?: boolean} = {}): PageObservers {
  const observed = new Set<PageElement>();
  let report: ((entries: {target: PageElement; isIntersecting: boolean}[]) => void) | null = null;
  vi.stubGlobal('Element', PageElement);
  vi.stubGlobal('Node', PageElement);
  vi.stubGlobal('IntersectionObserver', intersection ? class {
    constructor(run: typeof report) {report = run;}
    observe(el: PageElement) {observed.add(el);}
    unobserve(el: PageElement) {observed.delete(el);}
    disconnect() {observed.clear();}
  } : undefined);
  vi.stubGlobal('MutationObserver', mutation ? class {
    watcher: Watcher | null = null;
    constructor(readonly run: (records: Record_[]) => void) {}
    observe(root: PageElement) {
      this.watcher = {root, run: this.run, live: true};
      doc.watchers.push(this.watcher);
    }
    disconnect() {
      if (this.watcher) this.watcher.live = false;
    }
  } : undefined);
  return {
    observed,
    view: (els, inView = true) => report?.(els.filter(el => observed.has(el) || !inView).map(target => ({target, isIntersecting: inView}))),
  };
}

/** An event as the browser sends it to a target, with the pointer fields the engine reads. */
export function fire(doc: PageDocument, type: string, target: PageElement, values: Record<string, unknown> = {}) {
  const event = new Event(type);
  const fields = {target, pointerType: 'mouse', button: 0, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, relatedTarget: null, ...values};
  Object.defineProperties(event, Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, {value}])));
  doc.dispatchEvent(event);
}
