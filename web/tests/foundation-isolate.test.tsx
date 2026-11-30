import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { Figure, Verbatim, formatMoney, formatNumber, ownWords, verbatim } from '@beirut-time/ui/foundation';

const css = readFileSync(new URL('../styles/typography.css', import.meta.url), 'utf8');
const rule = (selector: string) => {
  const at = css.indexOf(`:where(${selector}) {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf('}', at));
};

describe('text set apart from its sentence', () => {
  it('shows a reference exactly as written, left to right, marked as a reference', () => {
    expect(renderToStaticMarkup(<Verbatim>ORD-1042</Verbatim>)).toBe('<bdi dir="ltr" class="bt-ltr" data-verbatim="">ORD-1042</bdi>');
    expect(renderToStaticMarkup(<Verbatim className="audit-id">op_7</Verbatim>)).toBe('<bdi dir="ltr" class="bt-ltr audit-id" data-verbatim="">op_7</bdi>');
  });

  it('wraps a reference in a string with left-to-right isolate marks where only text fits', () => {
    expect(verbatim('a.b@example.com')).toBe('\u2066a.b@example.com\u2069');
    expect(verbatim('')).toBe('');
  });

  it("keeps a person's own words in their own direction inside a string", () => {
    expect(ownWords('Karim')).toBe('\u2068Karim\u2069');
    expect(ownWords('كريم')).toBe('\u2068كريم\u2069');
  });

  it('keeps a formatted number whole in the page direction, with no direction of its own', () => {
    const arabic = renderToStaticMarkup(<Figure>{formatMoney(430000, 'USD', 'ar')}</Figure>);
    expect(arabic).toBe('<span class="bt-figure">٤٬٣٠٠٫٠٠ USD</span>');
    expect(arabic).not.toContain('dir=');
    expect(renderToStaticMarkup(<Figure className="l14-total">{formatNumber(3, 'en')}</Figure>)).toBe('<span class="bt-figure l14-total">3</span>');
  });

  it('isolates a figure without forcing a direction, and forces left to right only for a reference', () => {
    expect(rule('.bt-figure')).toContain('unicode-bidi: isolate');
    expect(rule('.bt-figure')).not.toContain('direction:');
    expect(rule('.bt-ltr')).toContain('direction: ltr');
  });
});
