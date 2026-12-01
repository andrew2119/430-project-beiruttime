import type { CSSProperties } from 'react';

/** The swatch's colour property: a strict #rrggbb hex from the catalogue, or nothing at all. */
export function swatchStyle(value:unknown):CSSProperties|null {
  if(typeof value!=='string'||!/^#[0-9a-f]{6}$/i.test(value)) return null;
  return {'--bo-swatch-colour':value} as CSSProperties;
}
