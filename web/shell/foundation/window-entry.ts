/** A window with its own address, open over the page under it. Opening one writes the
 * address through the browser's own history, so the page stays mounted and only the
 * address changes; that history entry carries this mark in its state. Moving into or
 * out of such an entry is no new page: the return memory leaves the page where it
 * stands (return-memory.tsx).
 *
 * Kept apart from the memory itself, which loads after every page shows and needs only
 * the mark. */
export const WINDOW_ENTRY = 'btWindow';

/** Whether a history entry's state marks a window open over its page. */
export const isWindowEntry = (state: unknown = typeof history === 'undefined' ? null : history.state) =>
  !!state && typeof state === 'object' && WINDOW_ENTRY in state;
