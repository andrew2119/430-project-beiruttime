import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Arrows were mirrored for Arabic by hand, one icon at a time, so sign in, sign out and send kept pointing the English way.
// Every direction icon now carries the one shared class that mirrors it right to left.

/** Icons that point along the reading direction. Up, down and turning icons read the same both ways. */
const DIRECTIONAL = /^(Arrow(Left|Right|UpRight|UpLeft|DownRight|DownLeft|BigLeft|BigRight)|Chevron(s)?(Left|Right)|Move(Left|Right)|LogIn|LogOut|Send|SendHorizontal|Reply|ReplyAll|Forward|Undo2?|Redo2?|CornerDown(Left|Right)|CornerUp(Left|Right))$/;
const FOLDERS = ['app', 'features', 'shell', '../packages/ui/src'];

const sources = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
  const path = join(folder, entry.name);
  if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sources(path);
  return /\.tsx$/.test(entry.name) && !/\.(test|spec)\.tsx$/.test(entry.name) ? [path] : [];
});

describe('direction icons mirror right to left', () => {
  const files = FOLDERS.flatMap(sources).map(path => ({ path, source: readFileSync(path, 'utf8') }));

  it('marks every direction icon with the shared mirrored class', () => {
    const bare: string[] = [];
    for (const { path, source } of files) {
      for (const match of source.matchAll(/<([A-Z][A-Za-z0-9]*)\b([^>]*)>/g)) {
        if (DIRECTIONAL.test(match[1]) && !/\bbt-directional\b/.test(match[2])) bare.push(`${path}: <${match[1]}${match[2]}>`);
      }
    }
    expect(bare).toEqual([]);
  });

  it('mirrors a written arrow in the shared class too', () => {
    const bare: string[] = [];
    for (const { path, source } of files) {
      for (const match of source.matchAll(/>([^<>{}]*[←→][^<>{}]*)</g)) {
        const before = source.slice(Math.max(0, match.index - 200), match.index + 1);
        if (!/className="bt-directional"[^<]*>$/.test(before)) bare.push(`${path}: ${match[1].trim()}`);
      }
    }
    expect(bare).toEqual([]);
  });

  it('declares the shared class once, mirrored only right to left', () => {
    const css = readFileSync('styles/bt-components.css', 'utf8');
    expect(css).toContain(':where([dir="rtl"] .bt-directional) { scale: -1 1; }');
    expect(css).not.toMatch(/:where\(\[dir="ltr"\] \.bt-directional\)/);
  });
});
