import type { CSSProperties, ReactNode } from 'react';

/**
 * The one reviewed place where a data colour reaches the page.
 * Only a name of plain lower-case words and a six-digit #rrggbb value pass;
 * each becomes a --bt-swatch-<name> custom property that the caller's own
 * class or SVG paint reads, so nothing else can ride in on a style.
 */
function checkedColors(colors: Record<string, string>): CSSProperties {
  const style: Record<string, string> = {};
  for (const [name, value] of Object.entries(colors)) {
    if (/^[a-z][a-z-]*$/.test(name) && /^#[\da-f]{6}$/i.test(value)) style[`--bt-swatch-${name}`] = value;
  }
  return style as CSSProperties;
}

/** A colour chip for one data colour; the class paints `var(--bt-swatch-color)`. */
export function Swatch({ hex, className }: { hex: string; className?: string }) {
  return <span className={className} aria-hidden="true" style={checkedColors({ color: hex })} />;
}

/** An SVG group whose shapes paint with `var(--bt-swatch-<name>)` for each checked colour. */
export function SwatchColors({ colors, children }: { colors: Record<string, string>; children?: ReactNode }) {
  return <g style={checkedColors(colors)}>{children}</g>;
}
