import type { Page } from '@playwright/test';

/**
 * Bounded boxes: what a person sees of every piece of text on the page once
 * worst-case data (tests/browser/fixtures/worst-case.ts) is in it.
 *
 * A text break is one of:
 * - "page": the page itself slides sideways (its scroll width beats its width);
 * - "spill": text runs past the left or right edge of the screen while part of it
 *   is still on screen (text wholly off screen is an off-canvas panel, not a break);
 * - "cut": a box that hides its overflow cuts the text part-way, sideways or
 *   mid-line, where a truncation the box draws on purpose (an ellipsis on the box
 *   itself, or a line clamp) is not a cut;
 * - "overlap": two pieces of text on the page's own layer draw over each other,
 *   counting absolutely positioned text (a badge or label placed over a row), but
 *   not text on a fixed or sticky layer (a header, a dialog, a toast), which floats
 *   over the page by design.
 *
 * Text a box scrolls (overflow auto or scroll, such as the shell's main tray or a
 * `.bt-scroll-region`) is reachable, so it is measured against the scroller
 * instead, and the scroller against the boxes around it. Hidden text (display
 * none, visibility hidden, opacity 0, the one-pixel screen-reader-only box) and
 * text wholly clipped away (a collapsed section) are not on screen and are skipped.
 */
export type TextBreak = { kind: 'page' | 'spill' | 'cut' | 'overlap'; text: string; where: string; by: number };

export async function textBreaks(page: Page, scope = 'body'): Promise<TextBreak[]> {
  return page.evaluate((selector) => {
    const root = document.querySelector(selector);
    if (!root) throw Error(`No ${selector} on the page`);
    const out: TextBreak[] = [];
    const width = document.documentElement.clientWidth;
    const pageOver = document.documentElement.scrollWidth - width;
    if (pageOver > 1) out.push({ kind: 'page', text: '', where: 'html', by: Math.round(pageOver) });

    const label = (el: Element) => {
      const parts: string[] = [];
      for (let node: Element | null = el; node && node !== document.body && parts.length < 3; node = node.parentElement) {
        const cls = [...node.classList].filter((name) => !/^(?:css|sc|jsx)-/.test(name)).slice(0, 2).join('.');
        parts.unshift(node.tagName.toLowerCase() + (cls ? `.${cls}` : ''));
      }
      return parts.join(' > ');
    };
    const short = (text: string) => text.trim().replace(/\s+/g, ' ').slice(0, 60);
    type Box = { left: number; right: number; top: number; bottom: number };
    const meet = (a: Box, b: Box): Box | null => {
      const box = { left: Math.max(a.left, b.left), right: Math.min(a.right, b.right), top: Math.max(a.top, b.top), bottom: Math.min(a.bottom, b.bottom) };
      return box.right - box.left > 0.5 && box.bottom - box.top > 0.5 ? box : null;
    };
    // The visible area of a box that clips: inside its borders and scrollbars.
    const inner = (el: Element): Box => {
      const r = el.getBoundingClientRect();
      const left = r.left + el.clientLeft;
      const top = r.top + el.clientTop;
      return { left, top, right: left + el.clientWidth, bottom: top + el.clientHeight };
    };
    const hidden = (el: Element) => {
      if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return true;
      for (let node: Element | null = el; node; node = node.parentElement) {
        const r = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        // The screen-reader-only recipe: a one-pixel box that clips everything in it.
        if ((r.width <= 1 || r.height <= 1) && style.overflow !== 'visible') return true;
        if (node.getAttribute('aria-hidden') === 'true' && Number(style.opacity) === 0) return true;
      }
      return false;
    };
    // A fixed or sticky layer floats over the page on purpose; absolute text sits on
    // the page's own layer and may not draw over its neighbours.
    const floats = (el: Element) => {
      for (let node: Element | null = el; node && node !== document.body; node = node.parentElement) {
        if (/^(?:fixed|sticky)$/.test(getComputedStyle(node).position)) return true;
      }
      return false;
    };

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => {
        if (!node.textContent?.trim()) return NodeFilter.FILTER_REJECT;
        const parent = node.parentElement;
        if (!parent || parent.closest('script, style, noscript, template, svg')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const pageText: { box: Box; el: Element; text: string }[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement!;
      if (hidden(parent)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5);
      if (!rects.length) continue;
      const fontSize = Number.parseFloat(getComputedStyle(parent).fontSize) || 16;
      // A line's box is the font's whole height, a little taller than a tight line
      // height; a box that hides overflow may trim that margin without cutting a letter.
      const slack = Math.max(2, fontSize * 0.25);
      const text = short(node.textContent || '');
      for (const rect of rects) {
        let box: Box | null = { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
        let cut: TextBreak | null = null;
        for (let el: Element | null = parent; el && box && el !== document.documentElement; el = el.parentElement) {
          const style = getComputedStyle(el);
          const clipsX = style.overflowX !== 'visible';
          const clipsY = style.overflowY !== 'visible';
          if (!clipsX && !clipsY) continue;
          const area = inner(el);
          const scrollsX = /^(?:auto|scroll)$/.test(style.overflowX);
          const scrollsY = /^(?:auto|scroll)$/.test(style.overflowY);
          const truncates = style.textOverflow === 'ellipsis' || style.webkitLineClamp !== 'none';
          const visible = meet(box, area);
          if (!visible) {
            box = null; // wholly clipped away: a collapsed or scrolled-away part, not on screen
            break;
          }
          if (!cut && !truncates) {
            const overX = clipsX && !scrollsX ? Math.max(area.left - box.left, box.right - area.right) : 0;
            const overY = clipsY && !scrollsY ? Math.max(area.top - box.top, box.bottom - area.bottom) - slack : 0;
            const over = Math.max(overX, overY);
            if (over > 1) cut = { kind: 'cut', text, where: label(el), by: Math.round(over) };
          }
          box = visible;
        }
        if (!box) continue;
        if (cut) {
          out.push(cut);
          break;
        }
        // Measured on what is left after the boxes around it clip it: an ellipsis box
        // hides the rest of a long name, so only the part still drawn can spill.
        const spill = Math.max(-box.left, box.right - width);
        if (spill > 1 && box.right > 0 && box.left < width) {
          out.push({ kind: 'spill', text, where: label(parent), by: Math.round(spill) });
          break;
        }
        if (!floats(parent)) pageText.push({ box, el: parent, text });
      }
    }
    // Two pieces of the page's own text drawing over each other (more than a sliver).
    for (let i = 0; i < pageText.length; i++) {
      for (let j = i + 1; j < pageText.length; j++) {
        const a = pageText[i];
        const b = pageText[j];
        if (a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el)) continue;
        const both = meet(a.box, b.box);
        if (both && (both.right - both.left) * (both.bottom - both.top) > 16) {
          out.push({ kind: 'overlap', text: `${a.text} / ${b.text}`, where: `${label(a.el)} | ${label(b.el)}`, by: Math.round(both.right - both.left) });
        }
      }
    }
    // One report per distinct break.
    const seen = new Set<string>();
    return out.filter((item) => {
      const key = `${item.kind}|${item.text}|${item.where}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, scope);
}

/** A break list as one readable line per break, for an assertion message. */
export const describeBreaks = (breaks: TextBreak[]) =>
  breaks.map((item) => `${item.kind} by ${item.by}px: '${item.text}' in ${item.where}`).join('\n');
