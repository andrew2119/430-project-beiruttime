"use client";
/* The page header's tabs: one look, the pane. The row is a floating glass bar and the
 * current tab is a pane of smoked glass that glides between the tabs and settles with
 * a small give.
 *
 * Tabs that change the address are links (or buttons in a navigation row) marked
 * aria-current="page". A row that only switches content in place is the foundation
 * Segmented control instead, so every in-place switch on the site is one control.
 *
 * The pane is measured from the current tab after layout and moves on transform only.
 * It is drawn in four pieces so its corners never stretch: a start cap and an end cap
 * (each a whole rounded key clipped to its own half) slide to the pane's two ends, and
 * the straight middle is a full-width strip seen through a window that rides with the
 * end cap, while the strip itself rides with the start cap. Every piece runs the same
 * timing, so the seams meet on every frame. Reduced motion: every move is instant.
 *
 * A tab link names its press a move within the section (`data-arrive="within"`). The
 * page it opens draws a fresh row, so the pane is carried over: when the page was
 * reached that way (the `data-arrival` mark on <html>, set by the shell's return
 * memory) and the row has the same tabs, the pane starts on the tab that was current
 * and glides to the new one, while the rest of the header stays still.
 *
 * Phones: a row that does not fit on one line (measured, never guessed: an invisible
 * single-line copy is compared with the room) turns into tiles with the icon over the
 * label, all side by side, so the current tab is never scrolled away. */
import * as React from "react";
import Link from "next/link";
import type { LucideIcon } from "lucide-react";
import { Segmented, type SegmentedOption } from "./foundation/segmented";
import { formatNumber } from "./foundation/numbers";

/** The one look (the stylesheet's `.bt-header-tabs[data-look="pane"]`). */
const LOOK = "pane";

export type HeaderTabItem = {
  id: string;
  label: string;
  icon?: LucideIcon;
  count?: React.ReactNode;
  /** A status tone: a dot before the label, painted from the shared tone tokens. */
  tone?: HeaderTabTone;
  /** A real prefetched link, preserving page-owned navigation. */
  href?: string;
};

export type HeaderTabTone = "green" | "amber" | "blue" | "rose" | "plum";

type Locale = "en" | "ar";

/** A count as the reader reads it: a number gets its digit shape and thousands
 *  separator ("1,284", never "1284"); anything else shows as given. */
export const shownCount = (count: React.ReactNode, locale: Locale = "en") =>
  typeof count === "number" ? formatNumber(count, locale) : count;

const prefersReduced = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** The pane's pieces. The pane box spans every tab from `origin` (the row's
 *  start, or further out when a right-to-left row overflows) and is `room` wide; it
 *  clips its pieces, so the middle's window never adds to the row's scroll range.
 *  `x` and `y` are the current tab's place inside that box. The middle strip and its
 *  window are `room` wide, so the window's end sits on the end cap and the strip's
 *  start on the start cap. */
function placePane(row: HTMLElement, origin: number, room: number, x: number, y: number, w: number, rad: number) {
  const pane = row.querySelector<HTMLElement>(":scope > .bt-header-pane");
  const [start, frame, end] = Array.from(pane?.children ?? []) as HTMLElement[];
  const strip = frame?.firstElementChild as HTMLElement | null | undefined;
  if (!pane || !start || !frame || !strip || !end) return;
  pane.style.left = `${origin}px`;
  pane.style.width = `${room}px`;
  start.style.width = `${2 * rad}px`;
  end.style.width = `${2 * rad}px`;
  frame.style.width = `${room}px`;
  strip.style.width = `${room}px`;
  start.style.transform = `translate(${x}px, ${y}px)`;
  end.style.transform = `translate(${x + w - 2 * rad}px, ${y}px)`;
  frame.style.transform = `translate(${x + w - rad - room}px, ${y}px)`;
  strip.style.transform = `translate(${x + rad - (x + w - rad - room)}px, 0px)`;
}

type Rect = { origin: number; room: number; x: number; y: number; w: number; rad: number };
const same = (a: Rect | null, b: Rect) =>
  !!a && a.origin === b.origin && a.room === b.room && a.x === b.x && a.y === b.y && a.w === b.w && a.rad === b.rad;

/** The pane's last place on the page being left, kept with the row's tabs it was on. */
let carried: { shape: string; rect: Rect } | null = null;
/** Whether the page drawing now was reached by a move within its section. */
const reachedWithin = () => typeof document !== "undefined" && document.documentElement.dataset.arrival === "within";

function TabInner({ it, locale }: { it: HeaderTabItem; locale: Locale }) {
  const Icon = it.icon;
  return (
    <>
      {Icon && <Icon aria-hidden />}
      {it.tone && <span className="bt-header-tab-dot" data-tone={it.tone} aria-hidden />}
      {/* data-text reserves the bold width, so the row never shifts when the
          current tab's label turns heavier. */}
      <span className="bt-header-tab-label hx-tab-label" data-text={it.label}>
        {it.label}
      </span>
      {it.count != null && <span className="bt-header-tab-count">{shownCount(it.count, locale)}</span>}
    </>
  );
}

/** An in-place row: the same items as one Segmented control. */
function InPlace({ items, value, onChange, label, locale }: { items: HeaderTabItem[]; value: string; onChange: (id: string) => void; label: string; locale: Locale }) {
  const options: SegmentedOption[] = items.map((it) => {
    const Icon = it.icon;
    return {
      value: it.id,
      count: typeof it.count === "number" ? it.count : null,
      label: (
        <span className="bt-header-switch-label" data-label={it.label}>
          {Icon && <Icon aria-hidden />}
          {it.tone && <span className="bt-header-tab-dot" data-tone={it.tone} aria-hidden />}
          <span>{it.label}</span>
          {it.count != null && typeof it.count !== "number" && <span className="bt-header-tab-count">{it.count}</span>}
        </span>
      ),
    };
  });
  return <Segmented className="bt-header-switch" label={label} value={value} onValueChange={onChange} options={options} locale={locale} />;
}

export function HeaderTabs({
  items,
  value,
  onChange,
  label,
  nav,
  locale = "en",
}: {
  items: HeaderTabItem[];
  value: string;
  onChange: (id: string) => void;
  label: string;
  nav?: boolean;
  locale?: Locale;
}) {
  const inPlace = !nav && !items.some((it) => it.href);
  const ref = React.useRef<HTMLElement>(null);
  const ruler = React.useRef<HTMLDivElement>(null);
  const last = React.useRef<Rect | null>(null);
  const [fit, setFit] = React.useState<"line" | "stack">("line");

  // The tabs' identity (ids, labels): a page re-renders with a fresh items array
  // every time, so the effects key on this instead.
  const shape = items.map((it) => `${it.id}:${it.label}`).join("|");

  /** The pane follows the current tab. A change of tab glides; the first placement
   *  and a change of the row's own size (a resize, the web font arriving) land at
   *  once, so the pane never slides in on load or chases a resizing window. The first
   *  placement on a page reached within the section glides from the carried place. */
  const measure = React.useCallback((instant: boolean) => {
    const el = ref.current;
    if (!el || el.clientWidth === 0) return;
    const a = el.querySelector<HTMLElement>(":scope > .bt-header-tab[data-on]");
    if (!a) {
      last.current = null;
      el.removeAttribute("data-measured");
      el.removeAttribute("data-glide");
      return;
    }
    const tabs = Array.from(el.querySelectorAll<HTMLElement>(":scope > .bt-header-tab"));
    const origin = Math.min(0, ...tabs.map((t) => t.offsetLeft));
    const room = Math.max(el.clientWidth, ...tabs.map((t) => t.offsetLeft + t.offsetWidth)) - origin;
    const w = a.offsetWidth;
    const h = a.offsetHeight;
    const rad = Math.min(parseFloat(getComputedStyle(a).borderTopLeftRadius) || 0, w / 2, h / 2);
    const next: Rect = { origin, room, x: a.offsetLeft - origin, y: a.offsetTop, w, rad };
    if (same(last.current, next)) return;
    const first = last.current === null;
    const from = first && !instant && reachedWithin() && carried?.shape === shape ? carried.rect : null;
    const still = instant || (first && !from);
    last.current = next;
    carried = { shape, rect: next };
    if (from) {
      // Drawn on the tab that was current, settled there, then sent to this one.
      el.removeAttribute("data-glide");
      placePane(el, from.origin, from.room, from.x, from.y, from.w, from.rad);
      el.setAttribute("data-measured", "");
      void el.getBoundingClientRect();
      el.setAttribute("data-glide", "");
    }
    if (still) el.removeAttribute("data-glide");
    placePane(el, next.origin, next.room, next.x, next.y, next.w, next.rad);
    el.setAttribute("data-measured", "");
    if (!still) return;
    // Settle the new place before the glide comes back, so it is not animated to.
    void el.getBoundingClientRect();
    requestAnimationFrame(() => ref.current?.setAttribute("data-glide", ""));
  }, [shape]);

  /** One line when every tab fits with its label beside its icon; tiles otherwise. */
  const checkFit = React.useCallback(() => {
    const el = ref.current;
    const r = ruler.current;
    if (!el || !r || el.clientWidth === 0) return;
    setFit(r.offsetWidth > el.clientWidth + 0.5 ? "stack" : "line");
  }, []);

  React.useLayoutEffect(() => {
    if (inPlace) return;
    checkFit();
    measure(false);
  });

  React.useEffect(() => {
    const el = ref.current;
    if (inPlace || !el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      checkFit();
      measure(true);
    });
    ro.observe(el);
    if (ruler.current) ro.observe(ruler.current);
    el.querySelectorAll(":scope > .bt-header-tab").forEach((t) => ro.observe(t));
    const fonts = document.fonts;
    const again = () => {
      checkFit();
      measure(true);
    };
    fonts?.addEventListener?.("loadingdone", again);
    return () => {
      ro.disconnect();
      fonts?.removeEventListener?.("loadingdone", again);
    };
  }, [checkFit, measure, shape, inPlace]);

  // A row wider than its room (many tabs on a narrow screen) keeps the current
  // tab in view.
  React.useEffect(() => {
    const el = ref.current;
    const a = el?.querySelector<HTMLElement>(":scope > .bt-header-tab[data-on]");
    if (!el || !a || el.scrollWidth <= el.clientWidth + 1) return;
    el.scrollTo({ left: a.offsetLeft - (el.clientWidth - a.offsetWidth) / 2, behavior: prefersReduced() ? "auto" : "smooth" });
  }, [value, fit]);

  if (inPlace) return <InPlace items={items} value={value} onChange={onChange} label={label} locale={locale} />;

  return (
    <>
      {/* Every row drawn here moves between pages or page sections, so it is page
          navigation, named for a screen reader by its label. */}
      <nav
        ref={ref}
        className="bt-header-tabs hx-tabs"
        aria-label={label}
        data-look={LOOK}
        data-fit={fit}
        data-count={items.length}
        data-nav=""
      >
        {/* The moving pane paints first, under the labels. */}
        <span className="bt-header-pane" aria-hidden>
          <span className="bt-header-pane-cap" data-end="start" />
          <span className="bt-header-pane-frame">
            <span className="bt-header-pane-mid" />
          </span>
          <span className="bt-header-pane-cap" data-end="end" />
        </span>
        {items.map((it) => {
          const on = it.id === value;
          if (it.href) {
            return (
              <Link key={it.id} href={it.href} prefetch className="bt-header-tab" data-arrive="within" aria-current={on ? "page" : undefined} data-on={on || undefined}>
                <TabInner it={it} locale={locale} />
              </Link>
            );
          }
          return (
            <button
              key={it.id}
              type="button"
              className="bt-header-tab"
              aria-current={on ? "page" : undefined}
              data-on={on || undefined}
              onClick={() => onChange(it.id)}
            >
              <TabInner it={it} locale={locale} />
            </button>
          );
        })}
      </nav>
      {/* The fit check: the same tabs on one line, invisible and outside the
          layout (a zero-size box that clips), measured against the row. */}
      <div className="bt-header-tabs-rulerbox hx-tabs-rulerbox" aria-hidden>
        <div ref={ruler} className="bt-header-tabs bt-header-tabs-ruler" data-look={LOOK} data-fit="line">
          {items.map((it) => (
            <span key={it.id} className="bt-header-tab" data-on={it.id === value || undefined}>
              <TabInner it={it} locale={locale} />
            </span>
          ))}
        </div>
      </div>
    </>
  );
}
