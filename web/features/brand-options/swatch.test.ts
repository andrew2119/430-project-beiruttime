import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Swatch } from './swatch';

const paint = (value: unknown) => renderToStaticMarkup(createElement(Swatch, { value }));

describe('the reviewed colour swatch', () => {
  it('paints a strict six-digit hex', () => {
    expect(paint('#1A2b3C')).toBe('<span class="bo-swatch" style="background-color:#1A2b3C" aria-hidden="true"></span>');
  });

  it('never lets an invalid colour reach the style', () => {
    for (const value of ['red', '#12345g', 'url(x)', '', '#abc', '#1a2b3c; color:red', ' #1a2b3c', '#1a2b3c ', 'var(--x)', null, undefined, 0x1a2b3c, {}]) {
      expect(paint(value), String(value)).toBe('');
    }
  });
});
