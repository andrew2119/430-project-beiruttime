import { test, expect, type Page } from '@playwright/test';

/**
 * Every control answers the moment it is pressed, not when it is let go.
 *
 * On each page every visible kind of button, button-styled link, tab, option and
 * row link is hovered, then held down with the mouse. Its pressed look must
 * differ from its hovered look: a raised control shrinks to between 95% and 98%,
 * a flat row may answer with a shade instead. The look read covers the control,
 * its ::before and ::after, its parent (a card that answers for its link) and
 * its children. Clicks are swallowed while the spec runs, so a press opens
 * nothing and the mouse is let go in place.
 *
 * Left out on purpose: links inside running text (they answer with their
 * underline and colour), fields and select triggers (drawn as fields, they take
 * no press), disabled controls, controls that open a menu on press-down, and
 * the option already chosen (pressing it changes nothing).
 */

test.skip(({ isMobile }) => isMobile, 'Pressed and held with a mouse');
test.setTimeout(240_000);

const PAGES = ['/internal/components', '/en/watches', '/en'];

const CONTROLS = [
  'button',
  'a[href]',
  '[role="button"]',
  '[role="tab"]',
  '[role="option"]',
  '[role="menuitem"]',
  'summary',
].join(',');

type Look = Record<string, string>;

/** Tags each control to try with data-press-probe, one per kind of control, and returns how many. */
async function tagControls(page: Page): Promise<string[]> {
  return page.evaluate((selector) => {
    const kinds = new Map<string, Element>();
    const skip = (element: Element): boolean => {
      const style = getComputedStyle(element);
      if (element.matches(':disabled, [aria-disabled="true"], [aria-haspopup]:not([aria-haspopup="false"]), select, input, textarea')) return true;
      if (element.closest('[inert], [aria-hidden="true"]')) return true;
      if (style.visibility !== 'visible' || style.pointerEvents === 'none') return true;
      const box = element.getBoundingClientRect();
      if (box.width < 8 || box.height < 8) return true;
      // A link set in running text answers with its underline and colour.
      if (element.tagName === 'A' && style.display === 'inline') return true;
      if (element.closest('.bt-select-trigger, [data-select-trigger]')) return true;
      return false;
    };
    // Pressing the option already chosen changes nothing, so one not chosen stands for its kind.
    const chosen = '[data-on], [role="radio"][aria-checked="true"], [role="tab"][aria-selected="true"], [role="option"][aria-selected="true"], [aria-current="page"]';
    for (const element of document.querySelectorAll(selector)) {
      if (skip(element) || element.matches(chosen)) continue;
      const kind = `${element.tagName.toLowerCase()}${element.getAttribute('role') ? `[${element.getAttribute('role')}]` : ''}.${[...element.classList].sort().join('.')}`;
      if (!kinds.has(kind)) kinds.set(kind, element);
    }
    let index = 0;
    for (const element of kinds.values()) element.setAttribute('data-press-probe', String(index++));
    return [...kinds.keys()];
  }, CONTROLS);
}

/** The look of a control, its pseudo layers, its parent and its children, as one flat record. */
function readLook(page: Page, index: number): Promise<Look> {
  return page.evaluate((probe) => {
    const element = document.querySelector(`[data-press-probe="${probe}"]`)!;
    const look: Record<string, string> = {};
    const props = ['transform', 'scale', 'translate', 'background-color', 'background-image', 'box-shadow', 'opacity', 'filter', 'border-color', 'color'];
    const take = (name: string, style: CSSStyleDeclaration) => {
      for (const prop of props) look[`${name} ${prop}`] = style.getPropertyValue(prop);
    };
    take('self', getComputedStyle(element));
    take('self::before', getComputedStyle(element, '::before'));
    take('self::after', getComputedStyle(element, '::after'));
    if (element.parentElement) {
      take('parent', getComputedStyle(element.parentElement));
      take('parent::before', getComputedStyle(element.parentElement, '::before'));
      take('parent::after', getComputedStyle(element.parentElement, '::after'));
    }
    [...element.querySelectorAll('*')].slice(0, 12).forEach((child, at) => take(`child ${at}`, getComputedStyle(child)));
    return look;
  }, index);
}

/** The scale a computed transform or scale value draws at, or 1. */
function scaleOf(look: Look): number {
  const scale = look['self scale'];
  if (scale && scale !== 'none') return Number(scale.split(' ')[0]);
  const matrix = /^matrix\(([^,]+),/.exec(look['self transform'] ?? '');
  return matrix ? Number(matrix[1]) : 1;
}

const changed = (from: Look, to: Look) => Object.keys(to).filter(key => from[key] !== to[key]);

for (const path of PAGES) {
  test(`every control on ${path} answers on press-down`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(path, { waitUntil: 'networkidle' });
    await page.evaluate(() => {
      const swallow = (event: Event) => { event.preventDefault(); event.stopImmediatePropagation(); };
      for (const type of ['click', 'auxclick', 'dragstart', 'contextmenu']) window.addEventListener(type, swallow, true);
    });
    const kinds = await tagControls(page);
    expect(kinds.length, 'the page shows controls to press').toBeGreaterThan(0);
    const silent: string[] = [];
    const outOfRange: string[] = [];
    for (const [index, kind] of kinds.entries()) {
      const control = page.locator(`[data-press-probe="${index}"]`);
      if (!(await control.isVisible())) continue;
      await control.scrollIntoViewIfNeeded();
      const box = await control.boundingBox();
      if (!box) continue;
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      // The control under the pointer must be this one (or inside it), or the press lands elsewhere.
      const reachable = await page.evaluate(([px, py, probe]) => {
        const top = document.elementFromPoint(px as number, py as number);
        return !!top && !!top.closest(`[data-press-probe="${probe}"]`);
      }, [x, y, index] as const);
      if (!reachable) continue;
      await page.mouse.move(x, y);
      await page.waitForTimeout(350);
      const hovered = await readLook(page, index);
      await page.mouse.down();
      let pressed = hovered;
      try {
        await expect.poll(async () => {
          pressed = await readLook(page, index);
          return changed(hovered, pressed).length;
        }, { timeout: 600, intervals: [50, 100, 150] }).toBeGreaterThan(0).catch(() => undefined);
        // Let the shrink settle before reading how far it went.
        await page.waitForTimeout(250);
        pressed = await readLook(page, index);
      } finally {
        await page.mouse.up();
        await page.mouse.move(0, 0);
        await page.keyboard.press('Escape');
      }
      if (changed(hovered, pressed).length === 0) silent.push(kind);
      const scale = scaleOf(pressed);
      if (scale !== scaleOf(hovered) && (scale < 0.95 || scale > 0.98)) outOfRange.push(`${kind} at ${scale}`);
    }
    expect(silent, `controls on ${path} with no pressed look`).toEqual([]);
    expect(outOfRange, `controls on ${path} that press outside 95% to 98%`).toEqual([]);
  });
}
