/**
 * The focus indicator actually painted around a control, measured in the page.
 *
 * Run it inside the page: `page.evaluate(readFocusIndicator, undefined)`. It reads the
 * outline and every solid ring drawn as a box shadow, and the contrast of each
 * against what sits under the control (its ancestors' backgrounds painted in
 * order, plus the control's own fill for an inset ring). The shared recipe is
 * the `:focus-visible` outline in styles/base.css and the foundation controls'
 * `--bt-ring` outline; a control that draws its own ring instead is measured
 * by the shadow it really paints, not by the custom properties it sets.
 */
export function readFocusIndicator(node: Element | null = document.activeElement) {
  if (!(node instanceof HTMLElement)) return null;
  const style = getComputedStyle(node);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const context = canvas.getContext('2d')!;
  const ancestors: Element[] = [];
  for (let parent = node.parentElement; parent; parent = parent.parentElement) ancestors.unshift(parent);
  const paintBackground = () => {
    context.clearRect(0, 0, 1, 1);
    for (const ancestor of ancestors) {
      context.fillStyle = getComputedStyle(ancestor).backgroundColor;
      context.fillRect(0, 0, 1, 1);
    }
  };
  const luminance = (rgba: number[]) =>
    rgba
      .slice(0, 3)
      .map((value) => {
        const channel = value / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      })
      .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
  paintBackground();
  const background = Array.from(context.getImageData(0, 0, 1, 1).data);
  const contrast = (color: string, onSurface = false) => {
    paintBackground();
    if (onSurface) {
      context.fillStyle = style.backgroundColor;
      context.fillRect(0, 0, 1, 1);
    }
    const under = Array.from(context.getImageData(0, 0, 1, 1).data);
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    const painted = Array.from(context.getImageData(0, 0, 1, 1).data);
    const levels = [luminance(under), luminance(painted)];
    return (Math.max(...levels) + 0.05) / (Math.min(...levels) + 0.05);
  };
  const outlineRatio = parseFloat(style.outlineWidth) > 0 && !['none', 'hidden'].includes(style.outlineStyle) ? contrast(style.outlineColor) : 1;
  // Ring custom properties alone do not prove paint: an inline shadow or a
  // native WebKit select can replace the final box-shadow declaration.
  const shadows: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < style.boxShadow.length; index++) {
    const char = style.boxShadow[index];
    if (char === '(') depth++;
    if (char === ')') depth--;
    if (char === ',' && depth === 0) {
      shadows.push(style.boxShadow.slice(start, index));
      start = index + 1;
    }
  }
  shadows.push(style.boxShadow.slice(start));
  const rings = shadows.flatMap((shadow) => {
    const inset = shadow.includes('inset');
    const color = shadow.match(/(?:rgba?|hsla?|oklab|oklch|lab|lch|color)\([^)]*\)|#[0-9a-f]+|\btransparent\b/i)?.[0];
    if (!color) return [];
    const lengths = shadow.replace(color, '').replace('inset', '').trim().split(/\s+/).map(parseFloat);
    // A ring is a solid spread with no offset and no blur, at least 2px wide.
    if (lengths.length !== 4 || lengths[0] !== 0 || lengths[1] !== 0 || lengths[2] !== 0 || lengths[3] < 2) return [];
    return [{ color, spread: lengths[3], inset, ratio: contrast(color, inset) }];
  });
  const ringRatio = Math.max(1, ...rings.map((ring) => ring.ratio));
  return {
    element: node.outerHTML,
    customReset: node.classList.contains('outline-none'),
    focusVisible: node.matches(':focus-visible'),
    background,
    outlineColor: style.outlineColor,
    outlineWidth: style.outlineWidth,
    outlineStyle: style.outlineStyle,
    outlineOffset: style.outlineOffset,
    boxShadow: style.boxShadow,
    ringColor: style.getPropertyValue('--tw-ring-color').trim(),
    rings,
    outlineRatio,
    ringRatio,
    ratio: Math.max(outlineRatio, ringRatio),
  };
}

export type FocusIndicator = NonNullable<ReturnType<typeof readFocusIndicator>>;
