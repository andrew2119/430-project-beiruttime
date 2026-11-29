import type { Shelf, Source } from './sources';
import { remember, type Fresh, type Seen } from './tracking';

/** Reads run a few at a time, so one tab never crowds the services. */
const TOGETHER = 4;
/** Watches already known are re-read this many per pass, in turn. */
const PER_PASS = 8;
/** A shelf is listed again every so many passes. */
const RELIST = 5;
/** A refused or absent source rests this many passes; any other failure backs off up to ten. */
const REFUSED = 20;
/** One source announces at most this many records from one read; the rest follow on the next. */
const AT_ONCE = 3;

export type WatchOptions = {
  sources: Source[];
  shelves: Shelf[];
  seen: Seen;
  signal: AbortSignal;
  visible: () => boolean;
  save: () => void;
  announce: (fresh: Fresh[]) => void | Promise<void>;
};

const refused = (error: unknown) => {
  const status = (error as { status?: unknown } | null)?.status;
  return status === 403 || status === 404;
};

type Page = {
  visibilityState: DocumentVisibilityState;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
};

/** Runs one pass after another until stopped: a full one at once and on each return to the tab,
 * then one every `pause` after the last has ended. Two passes never overlap. */
export function keepWatching(pass: (full: boolean) => Promise<void>, { signal, page, pause }: { signal: AbortSignal; page: Page; pause: number }) {
  let timer: ReturnType<typeof setTimeout> | undefined, running = false, returned = false;
  const run = async (full: boolean) => {
    if (signal.aborted) return;
    if (running) { returned ||= full; return; }
    clearTimeout(timer);
    running = true;
    try { await pass(full); } catch { /* The next pass reads again. */ }
    running = false;
    if (signal.aborted) return;
    if (returned) { returned = false; void run(true); } else timer = setTimeout(() => void run(false), pause);
  };
  const back = () => { if (page.visibilityState === 'visible') void run(true); };
  page.addEventListener('visibilitychange', back);
  signal.addEventListener('abort', () => { clearTimeout(timer); page.removeEventListener('visibilitychange', back); }, { once: true });
  void run(true);
}

/** One tab's watch over its own records. `pass` reads once; the caller decides when. A hidden tab
 * only records what it has not recorded yet, so that everything later shows when it is opened.
 * A full pass, made on opening a tab, reads everything at once. */
export function createWatch({ sources, shelves, seen, signal, visible, save, announce }: WatchOptions) {
  let turn = 0, cursor = 0;
  const stock = new Map<string, Source[]>();
  const rests = new Map<string, { until: number; failures: number }>();
  const resting = (id: string) => (rests.get(id)?.until ?? 0) > turn;
  const rest = (id: string, error: unknown) => {
    const failures = (rests.get(id)?.failures ?? 0) + 1;
    rests.set(id, { failures, until: turn + (refused(error) ? REFUSED : Math.min(2 ** failures, 10)) });
  };
  const read = async (source: Source) => {
    try {
      const rows = await source.read();
      if (signal.aborted) return;
      rests.delete(source.id);
      const fresh = remember(seen, source.id, rows, AT_ONCE);
      save();
      // Writing the news reads more records, so it counts among the reads running together.
      // News that cannot be written is no fault of the source.
      if (fresh.length) await Promise.resolve(announce(fresh.reverse())).catch(() => {});
    } catch (error) {
      if (!signal.aborted) rest(source.id, error);
    }
  };
  return {
    async pass(full: boolean) {
      turn++;
      const open = visible();
      for (const shelf of shelves) {
        if (signal.aborted) return;
        if (resting(shelf.id) || (stock.has(shelf.id) && !(open && (full || turn % RELIST === 0)))) continue;
        try {
          stock.set(shelf.id, await shelf.list());
          rests.delete(shelf.id);
        } catch (error) {
          rest(shelf.id, error);
        }
      }
      const unread = (source: Source) => !Object.hasOwn(seen, source.id);
      const listed = [...stock.values()].flat();
      const known = listed.filter(source => !unread(source));
      let again: Source[] = [];
      if (open && full) again = known;
      else if (open && known.length) {
        const from = cursor % known.length;
        again = [...known.slice(from), ...known.slice(0, from)].slice(0, PER_PASS);
        cursor = from + again.length;
      }
      const due = [...sources.filter(source => open || unread(source)), ...listed.filter(unread), ...again]
        .filter(source => !resting(source.id));
      for (let at = 0; at < due.length && !signal.aborted; at += TOGETHER) await Promise.all(due.slice(at, at + TOGETHER).map(read));
    },
  };
}
