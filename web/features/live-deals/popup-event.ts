import type { Deal } from './tracking';

/** Sent on the window each time a live pop-up shows, with the kind of news it carries, so a
 * page helper (the demo Lab) can notice it. It names no record and no person. */
export const LIVE_POPUP_SHOWN = 'bt:live-popup';
export type LivePopupShown = { kind: Deal['kind'] };
