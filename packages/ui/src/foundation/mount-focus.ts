'use client';

import { useCallback } from 'react';

/** Focuses an element once, the moment it appears because the person did
 * something on purpose (a step that opens, a result that replaces a form).
 * The returned callback ref is stable, so a re-render never takes focus
 * again. Pass `false` for a mount that should leave focus where it is. */
export function useMountFocus<T extends HTMLElement>(enabled = true) {
  return useCallback((node:T|null) => {
    if (node && enabled) node.focus({preventScroll:false});
  }, [enabled]);
}
