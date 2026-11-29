/** How one press is judged: what the browser recorded, boiled down to a reading, and the
 * pass or fail of each column of a row read from its three presses. Pure, so
 * scripts/press-verdict.test.mjs holds each rule to an example.
 */
import { BACKGROUND_READS } from './press-rows.mjs';

/** A layout move this large after the content has shown is a visible jump. */
export const JUMP = 0.05;

function kindOf(answer, origin, path) {
  const url = new URL(answer.url);
  if (url.origin !== origin) return 'other';
  // A page answer cannot be told apart from the router fetching other links ahead, which
  // it does again after every press. The page a press itself asks for is counted from the
  // requests (`navigations`); here only the destination's own answer counts, and only
  // when it was already on its way at the press and still awaited.
  if (url.searchParams.has('_rsc')) return url.pathname === path && answer.from < 0 ? 'page' : 'other';
  // A code file's address does not say which page it serves, so every code file that
  // lands before the content counts: a row cannot pass after waiting for its own code.
  if (url.pathname.startsWith('/_next/static/')) return /\.(js|css)$/.test(url.pathname) ? 'page' : 'other';
  if (url.pathname.startsWith('/_next/')) return 'other';
  if (!['fetch', 'xmlhttprequest'].includes(answer.type)) return 'other';
  return BACKGROUND_READS.some(pattern => pattern.test(url.pathname)) ? 'other' : 'data';
}

const succeeded = answer => !answer.stored
  && typeof answer.status === 'number' && ((answer.status >= 200 && answer.status <= 299) || answer.status === 304)
  && typeof answer.from === 'number' && typeof answer.to === 'number' && answer.to > answer.from;

/** One press, boiled down to what the verdicts read. Times are from the press. */
export function reading(raw, origin) {
  if (raw.pressed === null) return { missing: 'the press never reached the page' };
  if (raw.shown === null) return { missing: 'the content never showed', frames: raw.frames };
  // Every document fetches its own code, so an empty record is a broken record, and a row
  // must never pass "nothing was waited for" on the strength of one.
  if (raw.watched === 0) return { missing: 'the browser recorded no request at all for this page' };
  // An answer was waited for when it came over the network (not out of the browser's own
  // store) and landed after the press and before the content.
  const waitedFor = raw.answers.filter(answer => !answer.stored && answer.to > 0 && answer.to <= raw.shown).map(answer => ({ ...answer, kind: kindOf(answer, origin, raw.path) }));
  // A fresh read counts from the six-minute mark on for the late revisit, so a read made
  // while the page settled after the clock moved counts; for any other press, from the
  // arm. Never one begun before either.
  const freshFrom = typeof raw.marked === 'number' ? raw.marked : raw.armed;
  const fresh = new Set();
  for (const answer of [...(raw.before ?? []), ...raw.answers]) {
    if (!succeeded(answer) || (typeof freshFrom === 'number' && answer.from < freshFrom)) continue;
    const url = new URL(answer.url);
    const file = /\.[a-z\d]+$/i.test(url.pathname.split('/').at(-1) ?? '');
    if (kindOf(answer, origin, raw.path) === 'data' && !file) fresh.add(`${url.pathname} ${Math.round(answer.from)}-${Math.round(answer.to)}`);
  }
  if ((raw.fullLoad || raw.pressed === 0) && raw.document && succeeded(raw.document)) {
    fresh.add(`${raw.path} ${Math.round(raw.document.from)}-${Math.round(raw.document.to)}`);
  }
  const after = raw.frames.filter(frame => frame.at > raw.shown);
  const changed = raw.frames.find(frame => frame.at >= 0 && (frame.wait || frame.content || frame.moved));
  return {
    ms: Math.round(raw.shown),
    // The first drawn change after the press: a frame, the content, or the page moving.
    change: changed ? Math.round(changed.at) : Math.round(raw.shown),
    page: [...(raw.navigations ?? []), ...waitedFor.filter(answer => answer.kind === 'page').map(answer => new URL(answer.url).pathname)],
    data: waitedFor.filter(answer => answer.kind === 'data').map(answer => new URL(answer.url).pathname),
    early: waitedFor.filter(answer => answer.kind === 'data' && answer.from < 0).map(answer => new URL(answer.url).pathname),
    frame: [...new Set(raw.frames.filter(frame => frame.wait).map(frame => frame.wait))],
    dropped: after.some(frame => !frame.content),
    jump: Number(raw.shifts.filter(shift => shift.at > raw.shown + 20).reduce((sum, shift) => sum + shift.value, 0).toFixed(3)),
    // What the screen showed, change by change, and what was waited for and when: kept
    // in the readings so a slow press can be read afterwards.
    frames: raw.frames.slice(0, 60).map(frame => ({ ...frame, at: Math.round(frame.at) })),
    waits: waitedFor.filter(answer => answer.kind !== 'other').map(answer => `${new URL(answer.url).pathname} ${Math.round(answer.from)}-${Math.round(answer.to)}`),
    fresh: [...fresh],
  };
}

const withoutFirst = (values, test) => {
  const at = values.findIndex(test);
  return at < 0 ? values : [...values.slice(0, at), ...values.slice(at + 1)];
};

/** A read already on its way at a press counts as waited for only when it was on its way
 *  at that press in every attempt: one attempt's early start is the runner's timing, not
 *  the page's. The last attempt is kept, less the early reads the others did not share. */
export function selectAttemptPresses(attempts) {
  if (attempts.length === 1) return attempts[0];
  const selected = { ...attempts.at(-1) };
  for (const name of ['first', 'again', 'later']) {
    const press = selected[name];
    if (!press || press.missing) continue;
    const keep = new Map();
    for (const path of press.early) {
      if (!keep.has(path)) keep.set(path, Math.min(...attempts.map(attempt => attempt[name]?.early?.filter(entry => entry === path).length ?? 0)));
    }
    const seen = new Map();
    const removed = [];
    const early = press.early.filter(path => {
      const count = (seen.get(path) ?? 0) + 1;
      seen.set(path, count);
      if (count <= (keep.get(path) ?? 0)) return true;
      removed.push(path);
      return false;
    });
    let { data, waits } = press;
    for (const path of removed) {
      data = withoutFirst(data, entry => entry === path);
      const earlyWait = entry => {
        const match = entry.match(/^(.*) (-?\d+)-(-?\d+)$/);
        return match?.[1] === path && Number(match[2]) <= 0;
      };
      const filtered = withoutFirst(waits, earlyWait);
      waits = filtered === waits ? withoutFirst(waits, entry => entry.startsWith(`${path} `)) : filtered;
    }
    selected[name] = { ...press, data, early, waits };
  }
  return selected;
}

/** The pass or fail of each column for one row (METHODS in scripts/press-rows.mjs); null
 *  where a column does not apply. */
export function verdict({ first, again, later }, { byAddress = false, fixed = false } = {}) {
  // Strictly true or false: a press never made reads as a fail, not as nothing.
  const ok = press => Boolean(press) && !press.missing;
  const refreshed = press => fixed || Boolean(press?.fresh?.length);
  const steady = press => ok(press) && !press.dropped && press.jump < JUMP;
  if (byAddress) {
    return {
      code: null,
      intent: null,
      kept: null,
      refresh: ok(again) && !again.dropped && refreshed(again),
      frame: ok(again) && again.frame.length === 0,
      steady: steady(first) && steady(again),
    };
  }
  const nothingWaited = press => ok(press) && press.page.length === 0 && press.data.length === 0;
  const calm = press => ok(press) && press.frame.length === 0;
  return {
    code: ok(first) && first.page.length === 0,
    intent: ok(first) && first.data.length === 0,
    kept: nothingWaited(again),
    refresh: nothingWaited(later) && !later.dropped && refreshed(later),
    frame: calm(again) && calm(later),
    steady: steady(again) && steady(later),
  };
}
