import { describe, expect, it } from 'vitest';
import { initialsOf } from '../../packages/ui/src/foundation/initials';

/**
 * BT-UI-07: an avatar's initials are the first letter of the first and the last word, read as whole characters
 * (graphemes). The expected glyphs are written out by hand from that rule.
 */
const initials = (name:string) => initialsOf(name).join('');

describe('avatar initials take whole characters from the first and last words', () => {
  it('takes the first and last word of an ordinary name', () => {
    expect(initials('Rami Haddad')).toBe('RH');
    expect(initials('Christopher Alexander Montgomery')).toBe('CM');
    expect(initials('Aleksandra Wiśniewska-Kowalczyk')).toBe('AW');
  });

  it('gives one letter for a one-word name and upper-cases it', () => {
    expect(initials('dana')).toBe('D');
    expect(initials('Jo')).toBe('J');
  });

  it('skips a word that starts with an emoji instead of cutting the emoji in half', () => {
    expect(initials('🦊 Fox')).toBe('F');
    expect(initials('👩🏽‍💻 Priya Nair')).toBe('PN');
    expect(initials('Nova Collective 🎧')).toBe('NC');
  });

  it('never splits a letter from its accent', () => {
    // "E" followed by a combining acute accent: one character on screen, two code points.
    expect(initials('Émile Zola')).toBe('ÉZ');
    expect(initials('Ögün Şahin')).toBe('ÖŞ');
  });

  it('gives one letter even when its capital is two letters', () => {
    // Unicode upper-cases ß to SS and the ligature ﬁ to FI; the rule still asks for one letter from each word.
    expect(initials('ßeta Müller')).toBe('SM');
    expect(initials('ﬁona')).toBe('F');
  });

  it('ignores extra spaces around and between words', () => {
    expect(initials('  Sam   Lee ')).toBe('SL');
  });

  it('keeps scripts without capitals whole', () => {
    expect(initials('王秀英')).toBe('王');
    expect(initials('محمد علي')).toBe('مع');
  });

  it('shows the first whole character when no word starts with a letter', () => {
    expect(initials('🎧')).toBe('🎧');
    expect(initials('🇱🇧 2024')).toBe('🇱🇧');
  });

  it('is empty for an empty or blank name', () => {
    expect(initialsOf('')).toEqual([]);
    expect(initialsOf('   ')).toEqual([]);
  });
});
