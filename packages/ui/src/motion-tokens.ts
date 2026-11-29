const legacyPacing = new Set([
  '--ds-motion-fast', '--ds-motion-popover', '--ds-motion-overlay',
  '--ds-motion-theme', '--ds-motion-expressive', '--ds-motion-press',
  '--ds-motion-shimmer', '--ds-motion-image-reveal',
]);
// The exit step is left out on purpose: reduced motion keeps the short fade a
// pop-up or sheet closes on, so its hold still lasts that long.
const pacing = new Set([
  '--bt-motion-press', '--bt-motion-fast', '--bt-motion-popover',
  '--bt-motion-menu', '--bt-motion-overlay',
  '--bt-motion-image', '--bt-motion-gentle', '--bt-motion-theme',
  '--bt-motion-icon', '--bt-motion-pulse', '--bt-motion-highlight',
  '--bt-motion-rise', '--bt-locale-fade',
]);

/** Read at the action, never cache a theme/preference-dependent CSS value. */
export function readMotionToken(name: string, element?: Element): number | undefined {
  if (typeof window === 'undefined' || typeof document === 'undefined' || typeof getComputedStyle !== 'function') return undefined;
  const reduced = prefersReducedMotion();
  const token = reduced && pacing.has(name) ? '--bt-motion-none' : reduced && legacyPacing.has(name) ? '--ds-motion-reduced' : name;
  const raw = getComputedStyle(element ?? document.documentElement).getPropertyValue(token).trim();
  const match = /^(\+?\d*\.?\d+)(ms|s)$/i.exec(raw);
  if (!match) return undefined;
  const value = Number(match[1]) * (match[2].toLowerCase() === 's' ? 1000 : 1);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** Kept for its callers: motion is the same for every input, so nothing is recorded. */
export function markMotionInput(target: HTMLElement, input: 'pointer' | 'keyboard'): void {
  void target;
  void input;
}

/** Preference is queried when needed, including during an interrupted release. */
export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
