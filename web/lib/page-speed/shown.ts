/** A view shown again (a tab returned to, a kept panel opened) asks the engine to
 * refresh what is on screen and no longer fresh, behind the content. */
let refresh: (() => void) | null = null;

export function viewShown(): void {
  refresh?.();
}

export function onViewShown(run: () => void): () => void {
  refresh = run;
  return () => {
    if (refresh === run) refresh = null;
  };
}
