'use client';
import Link from 'next/link';
import { useCallback, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { markMotionInput } from '../motion-tokens';
import { inlineStartShift, readsRtl } from '../inline-start';
import { cn } from '../utils';
import { nextChoice } from './choice';
import { formatNumber } from './numbers';

export type SegmentedOption = {
  value: string;
  label: ReactNode;
  /** A small picture of what the option holds, drawn beside the label, or above it where the row is tight. */
  icon?: ReactNode;
  /** The option's own page. A row with addresses is navigation and its options are links. */
  href?: string;
  disabled?: boolean;
  count?: number | null;
  /** For a row of tabs: the option's own id and the id of the panel it shows, so the two can name each other. */
  id?: string;
  controls?: string;
  'aria-label'?: string;
};

function placeThumb(thumb: HTMLElement, at: number, length: number, vertical = false) {
  if (vertical) {
    thumb.style.width = '';
    thumb.style.minHeight = `${length}px`;
    thumb.style.transform = `translateY(${at}px)`;
  } else {
    thumb.style.width = `${length}px`;
    thumb.style.minHeight = '';
    thumb.style.transform = `translateX(${at}px)`;
  }
  thumb.dataset.at = String(at);
  thumb.dataset.length = String(length);
}
const isVertical = (row: HTMLElement) => row.dataset.orientation === 'vertical';

const MOVES = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']);
const overflows = (row: HTMLElement) => row.scrollWidth > row.clientWidth + 1;
const itemsOf = (row: HTMLElement) => Array.from(row.querySelectorAll<HTMLElement>('.bt-segment-item'));

/** One line where it fits; otherwise pictures over labels; otherwise one row that scrolls sideways. */
function fitRow(row: HTMLElement) {
  const thumb = row.querySelector<HTMLElement>('.bt-segment-thumb');
  // The thumb keeps its old place until it is placed again, so it must not count as content here.
  row.setAttribute('data-placing', '');
  if (thumb) placeThumb(thumb, 0, 0, isVertical(row));
  row.dataset.fit = 'line';
  // A column grows downwards, so it never stacks or scrolls sideways.
  if (isVertical(row)) { row.removeAttribute('data-overflow'); return; }
  const items = itemsOf(row);
  if (overflows(row) && items.length > 0 && items.every(item => item.querySelector('.bt-segment-icon'))) row.dataset.fit = 'stack';
  row.toggleAttribute('data-overflow', overflows(row));
}

/** Moves the thumb under the current option. Only a change of option glides; every other placement is immediate.
 * A glide between options of different sizes takes the new size at once and starts drawn at the old option's
 * place and size (a scale along the row from its start edge, or down a column from its top), then settles:
 * position and size move together on transform alone, so nothing around the row is laid out again while it moves. */
function place(row: HTMLElement, glide: boolean) {
  const thumb = row.querySelector<HTMLElement>('.bt-segment-thumb');
  if (!thumb) return;
  const active = row.querySelector<HTMLElement>('.bt-segment-item[data-on]');
  const still = !glide || !row.hasAttribute('data-measured');
  const fromAt = Number(thumb.dataset.at), fromLength = Number(thumb.dataset.length);
  row.toggleAttribute('data-placing', still);
  row.toggleAttribute('data-measured', Boolean(active));
  const vertical = isVertical(row);
  const rtl = !vertical && readsRtl(row);
  const length = active ? (vertical ? active.offsetHeight : active.offsetWidth) : 0;
  const at = active ? (vertical ? active.offsetTop : inlineStartShift(active, row, rtl)) : 0;
  // The thumb hangs from the row's inline-start side, so a size glide scales from that edge: the right one when the row reads right to left.
  if (!vertical) thumb.style.transformOrigin = rtl ? '100% 50%' : '';
  if (active && !still && fromLength > 0 && length > 0 && fromLength !== length) {
    row.setAttribute('data-placing', '');
    if (vertical) thumb.style.minHeight = `${length}px`; else thumb.style.width = `${length}px`;
    thumb.style.transform = vertical ? `translateY(${fromAt}px) scaleY(${fromLength / length})` : `translateX(${fromAt}px) scaleX(${fromLength / length})`;
    void thumb.offsetWidth;
    row.removeAttribute('data-placing');
    placeThumb(thumb, at, length, vertical);
  } else if (active) placeThumb(thumb, at, length, vertical);
  if (still) {
    void thumb.offsetWidth;
    row.removeAttribute('data-placing');
  }
}

/** A row wider than its room keeps the current option in view, in either reading direction. */
function reveal(row: HTMLElement) {
  const active = row.querySelector<HTMLElement>('.bt-segment-item[data-on]');
  if (!active || !row.hasAttribute('data-overflow')) return;
  const room = row.getBoundingClientRect();
  const box = active.getBoundingClientRect();
  row.scrollBy?.({ left: box.left + box.width / 2 - (room.left + room.width / 2), behavior: 'instant' });
}

/** The room the row sits in counts too: more of it can bring a stacked row back to one line without resizing the row. */
const sizesOf = (row: HTMLElement) => [row.parentElement?.clientWidth ?? 0, ...[row, ...itemsOf(row)].map(element => `${element.offsetWidth}x${element.offsetHeight}`)].join(' ');

/** The one toggle and tab row: one measured thumb; options never own independent active backgrounds. */
export function Segmented({ label, value, onValueChange, options, semantics = 'choice', orientation = 'horizontal', locale = 'en', disabled = false, className }: {
  label: string;
  value: string | null;
  onValueChange?: (value: string) => void;
  options: readonly SegmentedOption[];
  /** `tabs` for a row that swaps the content under it; `choice` for picking a value. Ignored when options have addresses. */
  semantics?: 'choice' | 'tabs';
  /** `vertical` stacks the options in a column, such as a section index beside the page; the thumb then slides up and down. */
  orientation?: 'horizontal' | 'vertical';
  locale?: 'en' | 'ar';
  disabled?: boolean;
  className?: string;
}) {
  const row = useRef<HTMLElement | null>(null);
  const sizes = useRef('');
  const observer = useRef<ResizeObserver | null>(null);
  const shown = useRef<{ shape: string; value: string | null } | null>(null);
  const links = options.some(option => option.href !== undefined);
  const tabs = !links && semantics === 'tabs';
  // What changes the row's widths or the elements it draws, as opposed to which option is current.
  const vertical = orientation === 'vertical';
  const shape = JSON.stringify([locale, links, vertical, ...options.map(option => [option.value, option.count ?? null, typeof option.label === 'string' ? option.label : null, Boolean(option.icon), links && (disabled || Boolean(option.disabled) || option.href === undefined)])]);

  const refit = useCallback(() => {
    const node = row.current;
    if (!node) return;
    fitRow(node);
    place(node, false);
    reveal(node);
    sizes.current = sizesOf(node);
  }, []);

  /** The row, its room and each of its options; options that arrive later are watched when they do. */
  const watch = useCallback(() => {
    const node = row.current;
    if (node) for (const element of [node.parentElement ?? node, node, ...itemsOf(node)]) observer.current?.observe(element);
  }, []);

  const attach = useCallback((node: HTMLElement | null) => {
    row.current = node;
    if (!node || typeof ResizeObserver === 'undefined') return;
    let frame = 0;
    // Measured on the next frame, so a change of fit never resizes what is being observed during its own report.
    const resized = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => { if (sizesOf(node) !== sizes.current) refit(); });
    });
    observer.current = resized;
    watch();
    return () => { cancelAnimationFrame(frame); resized.disconnect(); observer.current = null; row.current = null; };
  }, [refit, watch]);

  useLayoutEffect(() => {
    const node = row.current;
    if (!node) return;
    const before = shown.current;
    shown.current = { shape, value };
    if (before?.shape !== shape) {
      refit();
      watch();
    } else if (before.value !== value) {
      place(node, true);
      reveal(node);
    }
  }, [refit, watch, shape, value]);

  const first = options.findIndex(option => !disabled && !option.disabled);
  const current = options.findIndex(option => option.value === value && !disabled && !option.disabled);
  const stop = current >= 0 ? current : first;

  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const group = row.current;
    if (!group) return;
    markMotionInput(group, 'keyboard');
    // Tabs move along their own line only, so the other pair of arrows stays with the page.
    const across = vertical ? event.key === 'ArrowLeft' || event.key === 'ArrowRight' : event.key === 'ArrowUp' || event.key === 'ArrowDown';
    if (!MOVES.has(event.key) || (tabs && across)) return;
    const rtl = getComputedStyle(group).direction === 'rtl';
    event.preventDefault();
    const next = nextChoice(options.map(option => disabled || Boolean(option.disabled)), index, event.key, rtl);
    if (next < 0) return;
    const item = itemsOf(group)[next];
    item?.focus({ preventScroll: true });
    item?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    onValueChange?.(options[next].value);
  };

  const inner = (option: SegmentedOption) => <>
    {option.icon ? <span className="bt-segment-icon" aria-hidden="true">{option.icon}</span> : null}
    <span className="bt-segment-label" data-line={typeof option.label === 'string' || undefined}>{option.label}</span>
    {typeof option.count === 'number' && Number.isFinite(option.count) ? <> <bdi className="bt-segment-count bt-number">{formatNumber(option.count, locale)}</bdi></> : null}
  </>;
  const thumb = <span className="bt-segment-thumb" aria-hidden="true" />;

  if (links) {
    return <nav ref={attach} aria-label={label} className={cn('bt-segmented', className)} data-fit="line" data-orientation={vertical ? 'vertical' : undefined}>
      {thumb}
      {options.map(option => {
        const on = option.value === value;
        if (disabled || option.disabled || option.href === undefined) {
          return <span key={option.value} role="link" aria-disabled="true" className="bt-segment-item" data-on={on || undefined} aria-current={on ? 'page' : undefined} aria-label={option['aria-label']}>{inner(option)}</span>;
        }
        return <Link key={option.value} prefetch href={option.href} className="bt-segment-item" data-on={on || undefined} aria-current={on ? 'page' : undefined} aria-label={option['aria-label']}
          onPointerDown={event => { if (event.currentTarget.parentElement) markMotionInput(event.currentTarget.parentElement, 'pointer'); }}>{inner(option)}</Link>;
      })}
    </nav>;
  }

  return <div ref={attach} role={tabs ? 'tablist' : 'radiogroup'} aria-label={label} aria-orientation={tabs && vertical ? 'vertical' : undefined} aria-disabled={disabled || undefined} className={cn('bt-segmented', className)} data-fit="line" data-orientation={vertical ? 'vertical' : undefined}>
    {thumb}
    {options.map((option, index) => {
      const on = option.value === value;
      return <button key={option.value} type="button" id={option.id} role={tabs ? 'tab' : 'radio'} aria-controls={tabs ? option.controls : undefined} aria-checked={tabs ? undefined : on} aria-selected={tabs ? on : undefined} data-on={on || undefined}
        aria-label={option['aria-label']} disabled={disabled || option.disabled} tabIndex={index === stop ? 0 : -1} className="bt-segment-item"
        onPointerDown={event => { if (event.currentTarget.parentElement) markMotionInput(event.currentTarget.parentElement, 'pointer'); }}
        onClick={() => onValueChange?.(option.value)}
        onKeyDown={event => move(event, index)}>
        {inner(option)}
      </button>;
    })}
  </div>;
}
