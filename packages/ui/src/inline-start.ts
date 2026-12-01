/**
 * How far a piece hanging from its row's inline-start side (`inset-inline-start: 0`) moves to sit
 * under an item, as the x of a translateX. `offsetLeft` is a distance from the left edge in both
 * reading directions, so a right-to-left row measures from its right edge instead and the piece
 * moves leftwards. The item's offset parent is the row; rows that scroll sideways hold too, since
 * both the piece and the item are placed from the row's unscrolled box.
 */
export function inlineStartShift(
  item: Pick<HTMLElement, 'offsetLeft' | 'offsetWidth'>,
  row: Pick<HTMLElement, 'clientWidth'>,
  rtl: boolean,
) {
  return rtl ? item.offsetLeft + item.offsetWidth - row.clientWidth : item.offsetLeft;
}

/** Whether the row reads right to left. */
export const readsRtl = (row: Element) => getComputedStyle(row).direction === 'rtl';
