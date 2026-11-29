import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { glanceArea } from '../lib/page-speed/areas';
import { admitsSpeculation, startPageWarming, warmingAddress, type PageEngine, type PageSite } from '../lib/page-speed/engine';
import type { PageEntry, PageMatch } from '../lib/page-speed/pages';
import { ANSWER_HELD_MS, GLANCE_BATCH, NO_IDLE_CALLBACK_MS, POINTER_REST_MS, VISIBLE_CHECK_MS } from '../lib/page-speed/policy';
import { createReadScope, type ReadScope } from '../lib/page-speed/scope';
import type { Settle } from '../lib/page-speed/settle';
import type { PageReads } from '../lib/page-speed/definition';
import { PageDocument, fire, installPageDom, type PageElement, type PageObservers } from './helpers/page-dom';

/* The one warming path of the site: a link or a marked row the pointer rests on, presses
 * or focuses has its page fetched in full and its first reads asked at once; a link in a
 * glance area that is in view has its page fetched at an idle moment and its reads asked
 * once the page on screen has settled. The page table decides what an address is. */

let asked: string[];
const reads: PageReads = ({route, params, query, person, depth}) => void asked.push(`${route} ${JSON.stringify(params)}${query.size ? `?${query}` : ''} ${person ?? 'guest'} ${depth}`);
const contract = (route: string) => ({route, file: '', kind: 'reads', reason: '', content: '', read: '', proof: ''}) as PageEntry['contract'];
const table: Record<string, PageEntry> = {
  watch: {route: '/watches/[id]', contract: contract('/watches/[id]'), reads: async () => reads},
  watches: {route: '/watches', contract: contract('/watches'), reads: async () => reads},
  about: {route: '/about', contract: contract('/about'), reads: null, why: 'reads nothing'},
  inbox: {route: '/inbox', contract: contract('/inbox'), own: 'inbox'},
  search: {route: '/search', contract: contract('/search'), warm: false, why: 'a redirect'},
};
/** A small site: a watch with an id, the list, a page with no reads, an area still on
 * its own reads and a redirect, under any language prefix. */
const pages = (address: string): PageMatch | null => {
  const url = new URL(address, 'https://beirut-time.invalid');
  if (url.origin !== 'https://beirut-time.invalid') return null;
  const path = url.pathname.replace(/^\/(en|ar)(?=\/|$)/, '') || '/';
  const watch = path.match(/^\/watches\/([^/]+)$/);
  const entry = watch ? table.watch : Object.values(table).find(page => page.route === path);
  return entry ? {entry, params: watch ? {id: watch[1]} : {}, query: url.searchParams, address: url.pathname + url.search} : null;
};

let doc: PageDocument, dom: PageObservers, scope: ReadScope, prefetch: ReturnType<typeof vi.fn>, person: string | null;
let engine: PageEngine | null, released: (() => void)[], idle: Map<number, () => void>;
let calm: boolean, waiting: Set<() => void>, settleStopped: boolean;
const settle: Settle = {
  after: run => {
    if (calm) run();
    else waiting.add(run);
    return () => {waiting.delete(run);};
  },
  stop: () => {settleStopped = true;waiting.clear();},
};
function calmDown() {
  calm = true;
  const due = [...waiting];
  waiting.clear();
  due.forEach(run => run());
}
const fetched = () => prefetch.mock.calls.map(([href, options]) => `${href} ${options.kind}`);
const start = (more: Partial<PageSite> = {}) => (engine = startPageWarming({router: {prefetch}, scope, person: () => person, doc: doc as unknown as Document, pages, settle, ...more}));
/** The reads of a page are loaded on demand: let that land. */
const landed = async () => {for (let turn = 0; turn < 6; turn++) await Promise.resolve();};
function goIdle() {
  for (const [id, run] of [...idle]) {
    idle.delete(id);
    run();
  }
}
/** A glance area with the given links, registered as a view registers its own. */
function area(links: PageElement[], {own = false}: {own?: boolean} = {}) {
  const root = doc.el('section', own ? {'data-glance-own': ''} : {}, ...links);
  doc.body.append(root);
  released.push(glanceArea(root as unknown as Element)!);
  return root;
}

beforeEach(() => {
  vi.useFakeTimers();
  asked = [];
  person = null;
  calm = true;
  waiting = new Set();
  settleStopped = false;
  released = [];
  engine = null;
  doc = new PageDocument();
  doc.go('/en');
  dom = installPageDom(doc);
  scope = createReadScope('page-warming');
  prefetch = vi.fn();
  idle = new Map();
  let next = 0;
  vi.stubGlobal('requestIdleCallback', (run: () => void) => (idle.set(++next, run), next));
  vi.stubGlobal('cancelIdleCallback', (id: number) => idle.delete(id));
});
afterEach(() => {
  engine?.stop();
  released.forEach(release => release());
  scope.clear();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('intent, anywhere on the site', () => {
  it('readies what a resting mouse pointer is on, and nothing it only passes over', async () => {
    const passed = doc.link('/en/watches/a'), rested = doc.link('/en/watches/b');
    doc.body.append(passed, rested);
    start();
    fire(doc, 'pointerover', passed);
    vi.advanceTimersByTime(POINTER_REST_MS - 1);
    fire(doc, 'pointerout', passed, {relatedTarget: rested});
    fire(doc, 'pointerover', rested);
    vi.advanceTimersByTime(POINTER_REST_MS - 1);
    expect(fetched()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(fetched()).toEqual(['/en/watches/b full']);
    await landed();
    expect(asked).toEqual(['/watches/[id] {"id":"b"} guest open']);
  });

  it('keeps resting on a link while the pointer moves inside it, and lets go once it leaves', () => {
    const label = doc.el('span'), link = doc.el('a', {href: '/en/watches/a'}, label);
    doc.body.append(link);
    start();
    fire(doc, 'pointerover', link);
    fire(doc, 'pointerout', link, {relatedTarget: label});
    fire(doc, 'pointerover', label);
    vi.advanceTimersByTime(POINTER_REST_MS);
    expect(fetched()).toEqual(['/en/watches/a full']);
    prefetch.mockClear();
    const other = doc.link('/en/watches/b');
    doc.body.append(other);
    fire(doc, 'pointerover', other);
    fire(doc, 'pointerout', other, {relatedTarget: null});
    vi.advanceTimersByTime(POINTER_REST_MS);
    expect(fetched()).toEqual([]);
  });

  it('readies at once on a press, a touch or keyboard focus, for a link and for a marked row', async () => {
    const link = doc.link('/en/watches/a'), cell = doc.el('span'), row = doc.el('div', {'data-warm-href': '/en/watches/row'}, cell);
    doc.body.append(link, row);
    start();
    fire(doc, 'pointerdown', link, {pointerType: 'touch'});
    fire(doc, 'focusin', row);
    fire(doc, 'pointerdown', cell);
    expect(fetched()).toEqual(['/en/watches/a full', '/en/watches/row full', '/en/watches/row full']);
    await landed();
    expect(asked).toEqual([
      '/watches/[id] {"id":"a"} guest open',
      '/watches/[id] {"id":"row"} guest open',
      '/watches/[id] {"id":"row"} guest open',
    ]);
  });

  it('leaves a press that opens another window or a menu alone', () => {
    const link = doc.link('/en/watches/a');
    doc.body.append(link);
    start();
    for (const values of [{metaKey: true}, {ctrlKey: true}, {shiftKey: true}, {altKey: true}, {button: 2}]) fire(doc, 'pointerdown', link, values);
    fire(doc, 'pointerover', link, {pointerType: 'touch'});
    vi.advanceTimersByTime(POINTER_REST_MS);
    expect(fetched()).toEqual([]);
  });

  it('passes the address query and the signed-in person to the page reads', async () => {
    person = 'buyer:7';
    const link = doc.link('/ar/watches?brand=rolex&page=2#results');
    doc.body.append(link);
    start();
    fire(doc, 'focusin', link);
    expect(fetched()).toEqual(['/ar/watches?brand=rolex&page=2 full']);
    await landed();
    expect(asked).toEqual(['/watches {}?brand=rolex&page=2 buyer:7 open']);
  });

  it('sends loaded reads only for the same person with current access', async () => {
    const link = doc.link('/en/watches/a');
    doc.body.append(link);
    start();
    fire(doc, 'focusin', link);
    person = 'buyer:7';
    await landed();
    expect(asked).toEqual([]);
    fire(doc, 'focusin', link);
    scope.clear();
    await landed();
    expect(asked).toEqual([]);
    fire(doc, 'focusin', link);
    expect(fetched()).toHaveLength(2);
  });

  it('fetches the page of an area still on its own reads, and of a page that reads nothing, without asking reads', async () => {
    const own = doc.link('/en/inbox'), plain = doc.link('/en/about');
    doc.body.append(own, plain);
    start();
    fire(doc, 'focusin', own);
    fire(doc, 'focusin', plain);
    expect(fetched()).toEqual(['/en/inbox full', '/en/about full']);
    await landed();
    expect(asked).toEqual([]);
  });

  it('leaves alone what is no page of the site: other sites, files, new tabs, disabled links, redirects', () => {
    const links = [
      doc.link('https://other.invalid/watches/a'),
      doc.link('/en/unknown'),
      doc.link('/en/search?q=a'),
      doc.link('/en/watches/a', {download: ''}),
      doc.link('/en/watches/a', {target: '_blank'}),
      doc.link('/en/watches/a', {'aria-disabled': 'true'}),
      doc.el('a'),
    ];
    doc.body.append(...links);
    start();
    for (const link of links) fire(doc, 'focusin', link);
    expect(fetched()).toEqual([]);
    expect(warmingAddress(doc.link('/en/watches/a', {target: '_self'}) as unknown as Element, pages)?.address).toBe('/en/watches/a');
  });

  it('leaves the page on screen alone', () => {
    doc.go('/en/watches/a');
    const link = doc.link('/en/watches/a');
    doc.body.append(link);
    start();
    fire(doc, 'focusin', link);
    expect(fetched()).toEqual([]);
  });

  it('reads a link from the page it is on: a link within the page warms nothing, a relative one warms its own address', () => {
    doc.go('/en/watches');
    const skip = doc.link('#main-content'), section = doc.link('#settings-profile'), next = doc.link('?cursor=x'), sibling = doc.link('watches/b');
    doc.body.append(skip, section, next, sibling);
    start();
    fire(doc, 'focusin', skip);
    fire(doc, 'pointerover', section);
    vi.advanceTimersByTime(POINTER_REST_MS);
    expect(fetched()).toEqual([]);
    fire(doc, 'focusin', next);
    fire(doc, 'focusin', sibling);
    expect(fetched()).toEqual(['/en/watches?cursor=x full', '/en/watches/b full']);
  });

  it('readies what is already under the pointer or focused when it starts', async () => {
    const hovered = doc.link('/en/watches/a'), focused = doc.link('/en/watches/b');
    doc.body.append(hovered, focused);
    doc.hovered = [doc.body, hovered];
    doc.activeElement = focused;
    start();
    expect(fetched()).toEqual(['/en/watches/a full', '/en/watches/b full']);
    await landed();
    expect(asked).toHaveLength(2);
  });

  it('asks nothing ahead for a person who would not want it: hidden tab, offline, data saver, slow network', () => {
    const link = doc.link('/en/watches/a');
    doc.body.append(link);
    start();
    const view = doc.defaultView.navigator;
    for (const [apply, undo] of [
      [() => {doc.hidden = true;}, () => {doc.hidden = false;}],
      [() => {view.onLine = false;}, () => {view.onLine = true;}],
      [() => {view.connection.saveData = true;}, () => {view.connection.saveData = false;}],
      [() => {view.connection.effectiveType = '2g';}, () => {view.connection.effectiveType = '4g';}],
      [() => {view.connection.effectiveType = 'slow-2g';}, () => {view.connection.effectiveType = '4g';}],
    ] as const) {
      apply();
      expect(admitsSpeculation(doc as unknown as Document)).toBe(false);
      fire(doc, 'focusin', link);
      undo();
    }
    expect(fetched()).toEqual([]);
    expect(admitsSpeculation(doc as unknown as Document)).toBe(true);
  });

  it('stops when stopped', async () => {
    const link = doc.link('/en/watches/a');
    doc.body.append(link);
    start();
    fire(doc, 'pointerover', link);
    engine!.stop();
    vi.advanceTimersByTime(POINTER_REST_MS);
    fire(doc, 'focusin', link);
    await landed();
    expect(fetched()).toEqual([]);
    expect(settleStopped).toBe(true);
  });

  it('a failing router or a failing read load costs the page nothing', async () => {
    const link = doc.link('/en/watches/a');
    doc.body.append(link);
    const failing = {...table.watch, reads: () => Promise.reject(new Error('chunk failed'))} as PageEntry;
    start({router: {prefetch: () => {throw new Error('offline');}}});
    expect(() => fire(doc, 'focusin', link)).not.toThrow();
    engine!.stop();
    start({pages: address => ({...pages(address)!, entry: failing})});
    fire(doc, 'focusin', link);
    await landed();
    expect(asked).toEqual([]);
  });
});

describe('a glance at a menu or a list', () => {
  it('readies the links in view once idle, a bounded batch at a time, and their reads once the page has settled', async () => {
    const links = Array.from({length: GLANCE_BATCH + 2}, (_, at) => doc.link(`/en/watches/w${at}`));
    area(links);
    calm = false;
    start();
    dom.view(links);
    expect(fetched()).toEqual([]);
    goIdle();
    expect(fetched()).toHaveLength(GLANCE_BATCH);
    goIdle();
    expect(fetched()).toHaveLength(GLANCE_BATCH + 2);
    await landed();
    expect(asked).toEqual([]);
    calmDown();
    await landed();
    expect(asked).toHaveLength(GLANCE_BATCH + 2);
    expect(asked.every(line => line.endsWith(' glance'))).toBe(true);
  });

  it("readies the page's own views in the first batch, asked last so the router serves them first", () => {
    const menu = Array.from({length: GLANCE_BATCH}, (_, at) => doc.link(`/en/watches/menu${at}`));
    const own = [doc.link('/en/watches/own0'), doc.link('/en/watches/own1')];
    area(menu);
    area(own, {own: true});
    start();
    dom.view([...menu, ...own]);
    goIdle();
    const first = fetched();
    expect(first).toHaveLength(GLANCE_BATCH);
    expect(first.slice(-2).sort()).toEqual(['/en/watches/own0 full', '/en/watches/own1 full']);
  });

  it('takes over from the links only once it has asked for what is in view', () => {
    const link = doc.link('/en/watches/a'), takeOver = vi.fn();
    area([link]);
    start({onTakeOver: takeOver});
    expect(takeOver).not.toHaveBeenCalled();
    dom.view([link]);
    expect(takeOver).not.toHaveBeenCalled();
    goIdle();
    expect(takeOver).toHaveBeenCalledOnce();
    dom.view([link], false);
    dom.view([link]);
    goIdle();
    expect(takeOver).toHaveBeenCalledOnce();
  });

  it('takes over at once when nothing is in view to ask for, or the browser cannot tell what is', () => {
    const takeOver = vi.fn();
    area([doc.el('p')]);
    start({onTakeOver: takeOver});
    expect(takeOver).toHaveBeenCalledOnce();
    engine!.stop();
    installPageDom(doc, {intersection: false});
    const blind = vi.fn();
    area([doc.link('/en/watches/a')]);
    start({onTakeOver: blind});
    expect(blind).toHaveBeenCalledOnce();
  });

  it('drops a settled glance that left view, and asks it when it is glanced again', async () => {
    const link = doc.link('/en/watches/a');
    area([link]);
    calm = false;
    start();
    dom.view([link]);
    goIdle();
    dom.view([link], false);
    calmDown();
    await landed();
    expect(asked).toEqual([]);
    calm = false;
    dom.view([link]);
    goIdle();
    calmDown();
    await landed();
    expect(asked).toEqual(['/watches/[id] {"id":"a"} guest glance']);
  });

  it('drops a waiting glance whose address changed, that became the page on screen, or whose link was removed', async () => {
    const moved = doc.link('/en/watches/moved'), current = doc.link('/en/watches/current'), removed = doc.link('/en/watches/removed');
    area([moved, current, removed]);
    calm = false;
    start();
    dom.view([moved, current, removed]);
    goIdle();
    expect(fetched()).toHaveLength(3);
    moved.attrs.set('href', '/en/watches/elsewhere');
    doc.go('/en/watches/current');
    removed.remove();
    calmDown();
    await landed();
    expect(asked).toEqual([]);
  });

  it('a changed link in view is asked for its new address', async () => {
    const link = doc.link('/en/watches/a');
    area([link]);
    start();
    dom.view([link]);
    goIdle();
    await landed();
    link.setAttribute('href', '/en/watches/b');
    goIdle();
    await landed();
    expect(fetched()).toEqual(['/en/watches/a full', '/en/watches/b full']);
    expect(asked).toEqual(['/watches/[id] {"id":"a"} guest glance', '/watches/[id] {"id":"b"} guest glance']);
  });

  it('does not hold a sign of intent back for the page on screen', async () => {
    const link = doc.link('/en/watches/a');
    area([link]);
    calm = false;
    start();
    fire(doc, 'focusin', link);
    await landed();
    expect(asked).toEqual(['/watches/[id] {"id":"a"} guest open']);
  });

  it('drops the reads still waiting for the page on screen when it stops', async () => {
    const link = doc.link('/en/watches/a');
    area([link]);
    calm = false;
    start();
    dom.view([link]);
    goIdle();
    engine!.stop();
    calmDown();
    await landed();
    expect(asked).toEqual([]);
  });

  it('watches nothing outside a glance area: there, only a sign of intent readies a page', async () => {
    const link = doc.link('/en/watches/a');
    doc.body.append(link);
    start();
    expect(dom.observed.size).toBe(0);
    fire(doc, 'focusin', link);
    await landed();
    expect(asked).toEqual(['/watches/[id] {"id":"a"} guest open']);
  });

  it('covers an area drawn after it started, rows added to it later, and lets go of an area taken down', () => {
    start();
    const first = doc.link('/en/watches/a');
    const root = area([first]);
    expect([...dom.observed]).toEqual([first]);
    const later = doc.link('/en/watches/b');
    root.append(later);
    expect(dom.observed.has(later)).toBe(true);
    released.pop()!();
    expect(dom.observed.size).toBe(0);
  });

  it('watches an area marked before it registered itself the same way', () => {
    const link = doc.link('/en/watches/a');
    doc.body.append(doc.el('nav', {'data-bt-glance': ''}, link));
    start();
    expect(dom.observed.has(link)).toBe(true);
    dom.view([link]);
    goIdle();
    expect(fetched()).toEqual(['/en/watches/a full']);
  });

  it("asks a link's reads once while their answers are held, however often it scrolls back into view", async () => {
    const link = doc.link('/en/watches/a');
    area([link]);
    start();
    for (let pass = 0; pass < 3; pass++) {
      dom.view([link]);
      goIdle();
      await landed();
      dom.view([link], false);
    }
    expect(fetched()).toHaveLength(3);
    expect(asked).toHaveLength(1);
    vi.advanceTimersByTime(ANSWER_HELD_MS);
    dom.view([link]);
    goIdle();
    await landed();
    expect(asked).toHaveLength(2);
  });

  it('looks again at what is in view when the address changes: the page just left is now a destination', () => {
    doc.go('/en/watches/a');
    const back = doc.link('/en/watches/a');
    area([back]);
    start();
    dom.view([back]);
    goIdle();
    expect(fetched()).toEqual([]);
    doc.go('/en/watches/b');
    engine!.look();
    goIdle();
    expect(fetched()).toEqual(['/en/watches/a full']);
  });

  it('asks again for the pages in view as the router lets them go, while the tab is visible, without asking their reads', async () => {
    const link = doc.link('/en/watches/a');
    area([link]);
    start();
    dom.view([link]);
    goIdle();
    await landed();
    doc.hide();
    vi.advanceTimersByTime(VISIBLE_CHECK_MS);
    goIdle();
    expect(fetched()).toHaveLength(1);
    doc.hide(false);
    goIdle();
    expect(fetched()).toHaveLength(2);
    vi.advanceTimersByTime(VISIBLE_CHECK_MS);
    goIdle();
    await landed();
    expect(fetched()).toHaveLength(3);
    expect(asked).toHaveLength(1);
  });

  it('waits a short while for a batch where the browser has no idle callback, and drops it when stopped', () => {
    vi.stubGlobal('requestIdleCallback', undefined);
    const link = doc.link('/en/watches/a');
    area([link]);
    start();
    dom.view([link]);
    vi.advanceTimersByTime(NO_IDLE_CALLBACK_MS - 1);
    expect(fetched()).toEqual([]);
    engine!.stop();
    vi.advanceTimersByTime(1);
    expect(fetched()).toEqual([]);
  });

  it('glances at nothing where the browser has no visibility observer, and still readies a press', () => {
    const blind = installPageDom(doc, {intersection: false});
    const link = doc.link('/en/watches/a');
    area([link]);
    start();
    expect(blind.observed.size).toBe(0);
    fire(doc, 'pointerdown', link);
    expect(fetched()).toEqual(['/en/watches/a full']);
  });
});
