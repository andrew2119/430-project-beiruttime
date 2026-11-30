/** Memory only. Every clock the page-speed engine keeps is named here, once. */
export const ANSWER_FRESH_MS = 30_000;
export const ANSWER_HELD_MS = 30 * 60_000;
export const POINTER_REST_MS = 60;
export const PAGE_REQUEST_HELD_MS = 5 * 60_000;
export const VISIBLE_CHECK_MS = 60_000;
export const IDLE_BATCH = 4;
export const IDLE_TIMEOUT_MS = 1_000;
export const IDLE_FALLBACK_MS = 200;
/** How long the page must stay quiet (no page read asking, no file arriving) before a glance warms more. */
export const SETTLE_MS = 1_000;
/** Freshness clocks: how long an answer counts as current. A read picks one by name, and every view of it shares it. */
export const FRESH = Object.freeze({now:0,moment:10_000,list:ANSWER_FRESH_MS});
export type FreshClock = keyof typeof FRESH;
/** Follow clocks: how often a view that follows a live answer asks again while it stays open. */
export const FOLLOW = Object.freeze({live:15_000,steady:30_000});
export type FollowClock = keyof typeof FOLLOW;
