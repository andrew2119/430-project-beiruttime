/** Memory only. One clock set for every page the engine warms: an answer stays fresh
 * for 30 s and is held for 30 min, a pointer rest of 60 ms is intent, and links only
 * in view wait for one quiet second before their reads are asked. */
export const ANSWER_FRESH_MS = 30_000;
export const ANSWER_HELD_MS = 30 * 60_000;
export const POINTER_REST_MS = 60;
/** How often the pages in view are asked again, so none is gone for longer than this
 * after the router's own five-minute window for it runs out. */
export const VISIBLE_CHECK_MS = 60_000;
/** The longest an idle moment is waited for before a batch of glances is asked. */
export const IDLE_TIMEOUT_MS = 1_000;
/** Where the browser has no idle callback, the wait before a batch of glances. */
export const NO_IDLE_CALLBACK_MS = 200;
export const SETTLE_MS = 1_000;
/** How many links in view one idle moment asks for. */
export const GLANCE_BATCH = 12;
