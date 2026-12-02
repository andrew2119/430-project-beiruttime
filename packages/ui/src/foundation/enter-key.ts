import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

/** True only for an Enter that commits: not the Enter an input method (Arabic,
 * Japanese, Chinese or a phone's predictive keyboard) uses to confirm the word it is
 * composing. Older Safari reports that Enter only through keyCode 229, so both are read.
 * Every Enter that submits, moves on or adds an item goes through this guard. */
export function isCommitEnter(event: ReactKeyboardEvent | KeyboardEvent): boolean {
  const native = 'nativeEvent' in event ? event.nativeEvent : event;
  return event.key === 'Enter' && !native.isComposing && native.keyCode !== 229;
}
