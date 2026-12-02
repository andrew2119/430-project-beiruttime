import type { Deal } from '@/features/live-deals/tracking';
import type { LabAction } from './signal';
import type { SampleRole, SampleSet } from '@/features/identity/sample-accounts';

/** Words written in both languages. */
export type Bilingual = { en: string; ar: string };

/** How a step knows it happened.
 * `route`: the page reached; `path` has no locale prefix and matches exactly, or as a prefix
 * when `prefix` is set (`/offers/` reaches any one offer). With `keepsOrder`, the step reaches
 * an order's own page (`/orders/<id>`) and the tour keeps that order as its own.
 * `popup`: the live pop-up showed news of this kind on any sample tab of this browser.
 * `action`: the site confirmed this action worked in a tab of this browser (see ./signal.ts). */
export type DoneSignal =
  | { kind: 'route'; path: string; prefix?: boolean; keepsOrder?: boolean }
  | { kind: 'popup'; deal: Deal['kind'] }
  | { kind: 'action'; action: LabAction };

/** Who the step's button signs in as: one sample set's role. */
export type SampleSeat = { set: SampleSet; role: SampleRole };

/** A step anyone can do needs no sign-in: its button opens the page in this tab. */
export const guest = 'guest' as const;
export type StepPerson = SampleSeat | typeof guest;

/** One numbered step of the "How to try it" tour. */
export type LabStep = {
  /** Stable and unique; tour progress is stored under it. */
  id: string;
  /** The step's short title, listed on a computer. */
  title: Bilingual;
  /** One plain line: what to do and what you should see. */
  line: Bilingual;
  /** The sample person the button signs in as, or `guest` for a step that needs no sign-in.
   * The line names the same person ("As the buyer, ..."), or says no sign-in is needed. */
  sample: StepPerson;
  /** The page the button opens, with no locale prefix; it starts with a single slash. */
  path: string;
  /** Opens the tour's own order instead, once the tour has one, as this business sees it. */
  tourOrder?: { organization: string };
  /** What ticks the step green. */
  done: DoneSignal;
  /** What you should see on the page (presenter mode). */
  see?: Bilingual;
  /** A plain line to say aloud about what is happening and why the business needs it (presenter mode). */
  say?: Bilingual;
  /** The exact label of the ONE button to press on the page, as the page shows it. A step that is only looking has none. */
  press?: Bilingual;
  /** The page has a "Fill in the sample answers" button that does the typing (presenter mode says so). */
  fill?: boolean;
};

/** A group of steps with one plain line on why the business needs it. */
export type LabChapter = { id: string; title: Bilingual; why: Bilingual; stepIds: string[] };

/** One screen state on the review list, one click away. */
export type ReviewItem = {
  /** Stable and unique. */
  id: string;
  /** The state's name, such as "Outbid" or "Payment approved". */
  title: Bilingual;
  /** One plain line on what the screen shows. */
  line: Bilingual;
  /** The sample person who sees this state. */
  sample: SampleSeat;
  /** The page that shows it, with no locale prefix; it starts with a single slash. */
  path: string;
  /** Opens the tour's own order instead, once the tour has one, as this business sees it. */
  tourOrder?: { organization: string };
};
