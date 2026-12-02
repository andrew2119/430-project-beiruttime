import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Swatch } from '@beirut-time/ui/foundation';

const paint = (hex: unknown) => renderToStaticMarkup(createElement(Swatch, { hex, className: 'bo-swatch' } as { hex: string; className: string }));

describe('the Personalize colour chip on the shared foundation swatch', () => {
  it('paints a strict six-digit hex through the colour variable the page style reads', () => {
    expect(paint('#1A2b3C')).toBe('<span class="bo-swatch" aria-hidden="true" style="--bt-swatch-color:#1A2b3C"></span>');
  });

  // With no valid colour the chip carries no style attribute at all, and the page's own
  // `.bo-swatch:not([style])` rule draws nothing, so no empty chip shows.
  it('paints no colour for anything else, leaving no style for the page to draw', () => {
    for (const value of ['red', '#12345g', 'url(x)', '', '#abc', '#1a2b3c; color:red', ' #1a2b3c', '#1a2b3c ', 'var(--x)', null, undefined, 0x1a2b3c, {}]) {
      expect(paint(value), String(value)).toBe('<span class="bo-swatch" aria-hidden="true"></span>');
    }
  });
});
