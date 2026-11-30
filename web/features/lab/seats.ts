import { samplePagePath, sampleTabHref } from '@/features/identity/sample-accounts';
import type { SampleSeat } from './types';

/** One tab per sample person. A person's tab signs in once, from the first button that opens
 * it; every later button for that person sends the page to that same tab, which goes there
 * itself, already signed in. The demo answers repeated sign-ins with "Too many attempts", so a
 * second sign-in for the same person is never started while that person's tab is open.
 *
 * The tabs of one browser talk over a broadcast channel: the button asks "is this person's tab
 * open?", and the person's tab answers and goes to the page. With no answer the button opens
 * the tab. A tab just opened takes a moment to load and answer, so for a short while after
 * opening one the button leaves the page waiting in local storage instead of opening another,
 * and the new tab picks it up when it arrives. Messages carry a person and a page only, never
 * the kit key. */
const channelName = 'bt-lab-seats';
const waitingName = 'bt-lab-seat-waiting';
/** How long a tab has to answer before the button opens one. */
const answerWithin = 350;
/** How long after opening a tab the button trusts it to be on its way. */
const loadingFor = 20_000;

type Ask = { kind: 'go'; ask: string; seat: string; path: string };
type Answer = { kind: 'here'; ask: string; seat: string };
type Message = Ask | Answer;
type Waiting = Record<string, { opened: number; path?: string }>;

/** The parts of the browser the seats use, so a test can stand in for them. */
export type SeatPlace = {
  channel: () => Pick<BroadcastChannel, 'postMessage' | 'addEventListener' | 'removeEventListener' | 'close'> | null;
  open: (href: string) => void;
  now: () => number;
  wait: (ms: number) => Promise<void>;
};
const browser: SeatPlace = {
  channel: () => (typeof BroadcastChannel === 'function' ? new BroadcastChannel(channelName) : null),
  open: href => { window.open(href, '_blank', 'noopener,noreferrer'); },
  now: () => Date.now(),
  wait: ms => new Promise(done => setTimeout(done, ms)),
};

export const seatId = (seat: SampleSeat) => `${seat.set}:${seat.role}`;

/** Whether the Lab is drawn in this tab. Tabs answer for their person only through the Lab, so
 * where it is not drawn (anywhere but the demo copy) a button simply opens a tab, as before. */
let drawn = false;
export function labDrawn(): () => void {
  drawn = true;
  return () => { drawn = false; };
}

function readWaiting(): Waiting {
  try {
    const value = JSON.parse(localStorage.getItem(waitingName) ?? 'null') as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Waiting : {};
  } catch { return {}; }
}
function writeWaiting(next: Waiting) {
  try { localStorage.setItem(waitingName, JSON.stringify(next)); } catch { /* No storage: nothing waits. */ }
}

export type SeatOutcome = 'reused' | 'waiting' | 'opened' | 'no-key';

/** Takes one person to one page (no locale prefix): in their open tab when there is one, else
 * in a new tab that signs in once. The address with the key is built only here, at the click. */
export async function goToSeat(locale: 'en' | 'ar', seat: SampleSeat, path: string, key: string | null, place: SeatPlace = browser): Promise<SeatOutcome> {
  const id = seatId(seat);
  if (!drawn) {
    if (!key) return 'no-key';
    place.open(sampleTabHref(locale, seat.set, seat.role, key, path));
    return 'opened';
  }
  const channel = place.channel();
  if (channel) {
    const ask = `${place.now()}-${Math.random().toString(36).slice(2)}`;
    let heard = false;
    const hear = (event: Event) => {
      const data = (event as MessageEvent<Message>).data;
      if (data?.kind === 'here' && data.ask === ask && data.seat === id) heard = true;
    };
    channel.addEventListener('message', hear);
    channel.postMessage({ kind: 'go', ask, seat: id, path } satisfies Ask);
    await place.wait(answerWithin);
    channel.removeEventListener('message', hear);
    channel.close();
    if (heard) return 'reused';
  }
  const waiting = readWaiting();
  const mine = waiting[id];
  if (mine && place.now() - mine.opened < loadingFor) {
    writeWaiting({ ...waiting, [id]: { ...mine, path } });
    return 'waiting';
  }
  if (!key) return 'no-key';
  writeWaiting({ ...waiting, [id]: { opened: place.now() } });
  place.open(sampleTabHref(locale, seat.set, seat.role, key, path));
  return 'opened';
}

/** A person's own tab answers for that person and goes where it is sent. It also takes a page
 * left waiting for it while it was loading. A page from the channel or the waiting note goes
 * through the same check as a sample tab's next page, so nothing can send a tab off the site.
 * Returns the call that stops it answering. */
export function answerSeat(seat: SampleSeat, go: (path: string) => void, place: Pick<SeatPlace, 'channel'> = browser): () => void {
  const id = seatId(seat);
  const waiting = readWaiting();
  if (waiting[id]) {
    const { [id]: mine, ...rest } = waiting;
    writeWaiting(rest);
    const page = samplePagePath(mine?.path);
    if (page) go(page);
  }
  const channel = place.channel();
  if (!channel) return () => undefined;
  const hear = (event: Event) => {
    const data = (event as MessageEvent<Message>).data;
    const page = data?.kind === 'go' && data.seat === id ? samplePagePath(data.path) : null;
    if (!page) return;
    channel.postMessage({ kind: 'here', ask: data.ask, seat: id } satisfies Answer);
    go(page);
  };
  channel.addEventListener('message', hear);
  return () => { channel.removeEventListener('message', hear); channel.close(); };
}
