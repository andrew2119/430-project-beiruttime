import type { Page } from '@playwright/test';

/** The phone touch target: 44 by 44 CSS pixels, the size the foundation's
 *  `--bt-touch-target` token gives and tests/foundation/browser-matrix.js
 *  checks, with half a pixel of rendering precision. */
export const TOUCH_TARGET = 44;
export const TOUCH_EPSILON = 0.5;

/** Where the page's own controls live: the one main region the shell draws. */
const MAIN = '#main-content';
const CONTROLS = ['button', 'a', 'input', 'select', 'textarea', '[role=button]'].map((control) => `${MAIN} ${control}:visible`).join(', ');

/**
 * Every visible control in the page's main region whose touch target is under
 * 44 by 44, as "TAG name WxH" with fractional sizes kept. A native checkbox or
 * radio is measured by the label that carries its target. A control drawn
 * smaller than the target may meet it with an absolutely placed ::after touch
 * area; that area counts only where a tap at the middle of each of its edges
 * lands on the control.
 */
export async function undersizedTargets(page: Page): Promise<string[]> {
  return page.locator(CONTROLS).evaluateAll(
    (controls, { target, epsilon, main }) =>
      controls.flatMap((control) => {
        const labelled =
          control instanceof HTMLInputElement && ['checkbox', 'radio'].includes(control.type)
            ? control.closest('label') ?? (control.id ? document.querySelector<HTMLLabelElement>(`label[for="${CSS.escape(control.id)}"]`) : null)
            : null;
        const node = labelled ?? control;
        let box = node.getBoundingClientRect();
        const after = getComputedStyle(node, '::after');
        const inset = [after.top, after.right, after.bottom, after.left].map((value) => (value.endsWith('px') ? Number.parseFloat(value) : NaN));
        if (
          (box.width < target - epsilon || box.height < target - epsilon) &&
          after.content !== 'none' &&
          after.position === 'absolute' &&
          after.pointerEvents !== 'none' &&
          getComputedStyle(node).position !== 'static' &&
          !inset.some(Number.isNaN)
        ) {
          // From the top of the page and only as far as it takes.
          document.querySelector(main)?.scrollTo({ top: 0, behavior: 'instant' });
          node.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
          box = node.getBoundingClientRect();
          const [top, right, bottom, left] = inset;
          // The area sits on the control's padding box, read from its fractional
          // box and borders (clientWidth and clientHeight round).
          const style = getComputedStyle(node);
          const [borderTop, borderRight, borderBottom, borderLeft] = [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth].map(Number.parseFloat);
          const area = new DOMRect(
            box.left + borderLeft + left,
            box.top + borderTop + top,
            box.width - borderLeft - borderRight - left - right,
            box.height - borderTop - borderBottom - top - bottom,
          );
          const lands = [
            [area.left + area.width / 2, area.top + 0.5],
            [area.right - 0.5, area.top + area.height / 2],
            [area.left + area.width / 2, area.bottom - 0.5],
            [area.left + 0.5, area.top + area.height / 2],
          ].every(([x, y]) => {
            const hit = document.elementFromPoint(x, y);
            return !!hit && (hit === node || node.contains(hit));
          });
          if (lands && area.width >= box.width && area.height >= box.height) box = area;
        }
        return box.width >= target - epsilon && box.height >= target - epsilon
          ? []
          : [`${control.tagName} ${(control.getAttribute('aria-label') || control.textContent || '').trim().slice(0, 50)} ${box.width}x${box.height}`];
      }),
    { target: TOUCH_TARGET, epsilon: TOUCH_EPSILON, main: MAIN },
  );
}
