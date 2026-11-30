"use client";
/* The page header's pinned, condensing top card.
 *
 * One small observer per page header (mounted by the page header). It finds the box
 * that can stick (the header's outermost wrapper inside the page), marks it, and
 * measures the header once per layout change. Everything that moves is driven off
 * the main thread's script: sticky positioning
 * (web/styles/sticky.css) plus one scroll-linked progress on the tray's scroll
 * timeline, so scrolling never runs layout script and the page never reflows (the
 * header keeps its full open height in the page at all times).
 *
 * The card is pinned where it sits, with a crisp top and a clean lower edge. The
 * title, actions and tabs never fade. The fold follows scroll position frame by frame:
 * progress p = how far the page has scrolled / how much the card can shrink, so the
 * card's bottom edge rides on the page and it opens exactly as you scroll back up.
 * Browsers with scroll-driven animations run p as an animation on the tray's scroll
 * timeline whose range is the measured reach (no script while scrolling); elsewhere
 * one passive scroll listener scrubs a held copy of that animation in the same frame.
 * Reduced motion: no
 * in-between, the card sits open or condensed.
 *
 * Measured, never guessed: both states are read from the layout in one synchronous
 * pass with motion switched off. Its precise natural height stays reserved for the
 * condensed read (see holdRoom). Once measured, the resting reserve is the whole-pixel
 * offsetHeight. A measured value reaches the page only as the layout property it sizes
 * (a row's own maximum height, margins and padding, written as a straight line on the
 * progress), never as a custom property: the progress is the one value the card shares. */
import * as React from "react";
import { readMotionToken } from "@beirut-time/ui/motion";

type ScrollTimelineMaker = new (options: { source: Element; axis?: "block" | "inline" }) => AnimationTimeline;
type RangedAnimation = Animation & { rangeStart: unknown; rangeEnd: unknown };

/** The browser's scroll timeline, where it also takes a range on a script animation;
 *  null sends the card to the scroll listener instead. */
const scrollTimelineMaker = (): ScrollTimelineMaker | null => {
  if (typeof window === "undefined" || typeof Animation === "undefined" || !("rangeEnd" in Animation.prototype)) return null;
  const maker = (window as unknown as { ScrollTimeline?: ScrollTimelineMaker }).ScrollTimeline;
  return typeof maker === "function" ? maker : null;
};

/** p from 0 to 1 over the first `reach` pixels of the tray's scroll, holding either
 *  end outside it. The page's own scroll is the clock, so the progress is constant. */
function progressOn(w: HTMLElement, tray: HTMLElement, Maker: ScrollTimelineMaker, reach: number) {
  const run = w.animate([{ "--sx-p": 0 }, { "--sx-p": 1 }], {
    timeline: new Maker({ source: tray, axis: "block" }),
    fill: "both",
  }) as RangedAnimation;
  run.rangeStart = "0px";
  run.rangeEnd = `${reach}px`;
  return run;
}

/** The same progress held still, for the scroll listener to set by hand: it never plays,
 *  so its length is only the scale its place is read on (a motion token, so no time is
 *  written here). Null where the browser cannot animate a property at all. */
function progressHeld(w: HTMLElement) {
  const span = readMotionToken("--bt-motion-overlay", w);
  if (!span || typeof w.animate !== "function") return null;
  const run = w.animate([{ "--sx-p": 0 }, { "--sx-p": 1 }], { duration: span, fill: "both" });
  run.pause();
  return { set: (p: number) => { run.currentTime = p * span; }, cancel: () => run.cancel() };
}

/** A straight line from a measured open value to its condensed value on the progress. */
const along = (open: string, shut: string) => `calc(${open} + (${shut} - ${open}) * var(--sx-p))`;

const shown = (el: Element | null | undefined): el is HTMLElement =>
  !!el && el instanceof HTMLElement && el.offsetParent !== null && el.offsetHeight > 0;

/** The box that sticks: the header's outermost wrapper that holds nothing else (its
 *  parent is taller), skipping boxless (display: contents) wrappers. */
function findRoot(wrap: HTMLElement, tray: HTMLElement) {
  let root = wrap;
  let n = wrap.parentElement;
  while (n && n !== tray) {
    if (getComputedStyle(n).display === "contents") {
      n = n.parentElement;
      continue;
    }
    // The box already pinned keeps its open height reserved while the card inside is
    // condensed, so it still counts as the header's own wrapper.
    if (!n.hasAttribute("data-sx-root") && n.offsetHeight > root.offsetHeight + 1) break;
    root = n;
    n = n.parentElement;
  }
  // The box the root sticks inside: the next real box up.
  let host = root.parentElement;
  while (host && host !== tray && getComputedStyle(host).display === "contents") host = host.parentElement;
  return { root, host };
}

/** The pieces that fold away when the card condenses: the row above the title (a
 *  back control or a family bar), the count or sub line, the filters row, the pills when the page also has tabs, and whatever sits under the card
 *  (status line, notice). The title line (with its actions) and the tabs always stay.
 *  Read while open. */
function foldPieces(wrap: HTMLElement): HTMLElement[] {
  const head = wrap.querySelector<HTMLElement>(".bt-header-panel");
  const zone = wrap.querySelector<HTMLElement>(".bt-header-zone");
  if (!head || !zone) return [];
  const title = head.querySelector<HTMLElement>(":scope > .bt-header-titlerow");
  const nav = head.querySelector<HTMLElement>(":scope > .bt-header-nav");
  const pieces = [
    head.querySelector<HTMLElement>(":scope > .bt-header-lead"),
    title?.querySelector<HTMLElement>(".bt-header-count"),
    title?.querySelector<HTMLElement>(".bt-header-sub"),
    head.querySelector<HTMLElement>(":scope > .bt-header-tools"),
    shown(nav) ? head.querySelector<HTMLElement>(":scope > .bt-header-views") : null,
    ...[...zone.children].filter((c) => c !== head && !c.matches(".bt-header-strip")),
  ];
  return pieces.filter((el): el is HTMLElement => shown(el));
}

/** The rows that stay and only tighten their spacing: the tabs, or the pills when the
 *  page has no tabs. */
function keptRows(wrap: HTMLElement, folding: HTMLElement[]): HTMLElement[] {
  const head = wrap.querySelector<HTMLElement>(".bt-header-panel");
  if (!head) return [];
  return [head.querySelector<HTMLElement>(":scope > .bt-header-nav"), head.querySelector<HTMLElement>(":scope > .bt-header-views")].filter(
    (el): el is HTMLElement => shown(el) && !folding.includes(el),
  );
}

/** The next block of the page's own flow after the header box, if there is one. */
function blockAfter(root: HTMLElement) {
  let next = root.nextElementSibling as HTMLElement | null;
  while (next && (next.offsetParent === null || getComputedStyle(next).position === "absolute")) {
    next = next.nextElementSibling as HTMLElement | null;
  }
  return next;
}

/** The page's own gap under the header box (to its next block), which the solid strip
 *  covers too, so the page passes under a straight edge with the gap kept. */
function gapBelow(root: HTMLElement) {
  const next = blockAfter(root);
  if (!next) return 0;
  const parent = root.parentElement;
  const pcs = parent ? getComputedStyle(parent) : null;
  const flow = pcs && /flex|grid/.test(pcs.display) ? parseFloat(pcs.rowGap) || 0 : 0;
  const mb = parseFloat(getComputedStyle(root).marginBottom) || 0;
  const mt = parseFloat(getComputedStyle(next).marginTop) || 0;
  return flow + (flow ? mb + mt : Math.max(mb, mt));
}

/** A box's used border-box height at layout precision. */
const heightOf = (el: Element) => el.getBoundingClientRect().height;

/** Lends the header box's bottom margin the exact room lost in the condensed layout,
 *  so everything after it stays in place at layout precision. Blocks stacked in plain
 *  flow share one margin, the larger of the box's bottom and the next block's top, so
 *  the loan goes on top of that one; in a flex or grid box the margins stand apart and
 *  it goes on the box's own. An inline margin outranks every stylesheet margin (none
 *  forces its priority), so the loan always holds. Returns the way back. */
function holdRoom(root: HTMLElement, room: number) {
  const parent = root.parentElement;
  const next = parent && !/flex|grid/.test(getComputedStyle(parent).display) ? blockAfter(root) : null;
  const own = parseFloat(getComputedStyle(root).marginBottom) || 0;
  const shared = next ? Math.max(own, parseFloat(getComputedStyle(next).marginTop) || 0) : own;
  const before = root.style.marginBlockEnd;
  root.style.marginBlockEnd = `${shared + room}px`;
  return () => {
    root.style.marginBlockEnd = before;
  };
}

/** The layout properties a folding row is written on. */
const FOLD_STYLE = ["max-block-size", "margin-block-start", "margin-block-end"];
const STATE_MARKS = ["data-sx-c", "data-sx-rest", "data-sx-under", "data-sx-still", "data-sx-measuring", "data-sx-ready"];

/** Mounted inside the header's `.bt-header`; draws only the solid strip behind the
 *  pinned card (sticky.css), whose lower edge it places. */
export function StickyHeader({ wrap }: { wrap: React.RefObject<HTMLDivElement | null> }) {
  const stripRef = React.useRef<HTMLSpanElement>(null);
  React.useEffect(() => {
    const w = wrap.current;
    const strip = stripRef.current;
    if (!w) return;
    /** Pins the card inside its tray, until the header leaves it. */
    const pin = (tray: HTMLElement) => {
      let root: HTMLElement | null = null;
      let frame = 0;

      // Progress p = scrolled / reach, frame by frame.
      let reach = 0; // how much the card shrinks, so how far the page scrolls while it does
      let below = 0; // the page's own gap under the header box, which the strip covers
      let clipped = "";
      let folds: HTMLElement[] = [];
      let kept: HTMLElement[] = [];
      let padded: HTMLElement | null = null;
      let scrollFrame = 0;
      const Maker = scrollTimelineMaker();
      let progress: RangedAnimation | null = null;
      let held: ReturnType<typeof progressHeld> = null;
      /** The progress follows the measured reach: on the tray's scroll timeline where the
       *  browser has one, otherwise held for the scroll listener. None while nothing folds. */
      const follow = () => {
        if (reach < 1) {
          progress?.cancel();
          progress = null;
          held?.cancel();
          held = null;
          return;
        }
        if (!Maker) held ??= progressHeld(w);
        else if (!progress) progress = progressOn(w, tray, Maker, reach);
        else progress.rangeEnd = `${reach}px`;
      };
      const reduce = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
      const unfold = (el: HTMLElement) => {
        el.removeAttribute("data-sx-fold");
        FOLD_STYLE.forEach((k) => el.style.removeProperty(k));
      };
      const unkeep = (el: HTMLElement) => {
        el.removeAttribute("data-sx-keep");
        el.style.removeProperty("margin-block-start");
      };
      const unpad = () => {
        padded?.style.removeProperty("padding-block-start");
        padded?.style.removeProperty("padding-block-end");
        padded = null;
      };
      const unclip = (r: HTMLElement) => {
        r.style.removeProperty("clip-path");
        clipped = "";
      };
      const releaseCard = (r: HTMLElement) => {
        folds.forEach(unfold);
        kept.forEach(unkeep);
        unpad();
        unclip(r);
        folds = [];
        kept = [];
        reach = 0;
        below = 0;
        follow();
        STATE_MARKS.forEach((a) => r.removeAttribute(a));
        r.style.removeProperty("min-block-size");
        r.style.removeProperty("--sx-reach");
        strip?.style.removeProperty("bottom");
      };
      /** Reads the open and condensed card in one synchronous pass: the open layout,
       *  every piece's own height and margins, then the layout at p = 1. Keeps the exact
       *  natural border-box height reserved, so the box and page below stay in place in
       *  every layout the pass asks for; returns the whole-pixel condensed reading. */
      const measure = (r: HTMLElement) => {
        r.setAttribute("data-sx-measuring", "0");
        r.removeAttribute("data-sx-ready");
        folds.forEach(unfold);
        kept.forEach(unkeep);
        unpad();
        unclip(r);
        // The card opens under the reserve, and only then does the reserve come off. A
        // browser that sizes the box once more before it restyles the card inside (the
        // card sits in a size container) would otherwise meet the condensed card with no
        // reserve: a page one fold shorter for that layout. Settle the card itself before
        // reading the wrapper's natural height, not its previous rounded reserve.
        void w.offsetHeight;
        r.style.removeProperty("min-block-size");
        const head = w.querySelector<HTMLElement>(".bt-header-panel");
        const list = foldPieces(w);
        const keepList = keptRows(w, list);
        // Every open value is read before any is written, so the pass lays out once.
        const opened = list.map((el) => {
          const cs = getComputedStyle(el);
          return { el, height: el.offsetHeight, top: cs.marginTop, bottom: cs.marginBottom };
        });
        const keptOpen = keepList.map((el) => ({ el, top: getComputedStyle(el).marginTop }));
        const pad = head ? getComputedStyle(head) : null;
        const padTop = pad?.paddingTop ?? "0px";
        const padBottom = pad?.paddingBottom ?? "0px";
        // Each piece runs from its open value at p = 0 to its condensed value at p = 1.
        for (const piece of opened) {
          piece.el.style.maxBlockSize = `calc((1 - var(--sx-p)) * ${piece.height}px)`;
          piece.el.style.marginBlockStart = `calc((1 - var(--sx-p)) * ${piece.top})`;
          piece.el.style.marginBlockEnd = `calc((1 - var(--sx-p)) * ${piece.bottom})`;
          piece.el.setAttribute("data-sx-fold", "");
        }
        for (const row of keptOpen) {
          const nav = row.el.matches(".bt-header-nav");
          row.el.style.marginBlockStart = along(row.top, nav ? "var(--ds-space-2)" : "(var(--ds-gap-row) - var(--bt-header-slop))");
          row.el.setAttribute("data-sx-keep", nav ? "nav" : "views");
        }
        // The card's padding tightens to the slim bar's; under tabs the row keeps its own.
        if (head) {
          head.style.paddingBlockStart = along(padTop, "(var(--ds-space-3) - var(--bt-header-slop))");
          if (!head.hasAttribute("data-nav")) head.style.paddingBlockEnd = along(padBottom, "(var(--ds-space-3) - var(--bt-header-slop))");
          padded = head;
        }
        const open = r.offsetHeight;
        // The exact open border-box height goes on reserve before the card condenses.
        // The condensed box can only be read with the reserve off, so for that layout its
        // bottom margin holds the exact room the card gives up, read at layout precision.
        const zone = w.querySelector<HTMLElement>(".bt-header-zone");
        const openBox = heightOf(r);
        const around = zone ? openBox - heightOf(zone) : 0;
        r.style.minBlockSize = `${openBox}px`;
        r.setAttribute("data-sx-ready", "");
        r.setAttribute("data-sx-measuring", "1");
        const room = zone ? heightOf(r) - heightOf(zone) - around : 0;
        const release = room > 0 ? holdRoom(r, room) : null;
        r.style.removeProperty("min-block-size");
        const shut = r.offsetHeight;
        r.style.minBlockSize = `${openBox}px`;
        release?.();
        below = gapBelow(r);
        strip?.style.setProperty("bottom", `${-below}px`);
        reach = Math.max(0, open - shut);
        // The measured reach stays readable on the box, in pixels (the browser fold
        // helper, tests/browser/helpers/header-fold.ts, reads this property).
        r.style.setProperty("--sx-reach", `${Math.max(1, reach)}px`);
        void r.offsetHeight;
        r.removeAttribute("data-sx-measuring");
        // Keep fractional precision during the loan, but rest on the same whole pixel
        // as the open read. Rounding the loan itself would move the page during that read.
        r.style.minBlockSize = `${open}px`;
        folds = list;
        kept = keepList;
        return shut;
      };
      /** Each scroll frame: the light state flags, and p itself where the browser has no
       *  scroll timeline (set in the same frame, so it never trails the page). */
      const evaluate = () => {
        scrollFrame = 0;
        const r = root;
        if (!r) return;
        const scrollTop = tray.scrollTop;
        const top = Math.max(0, scrollTop);
        const done = reach >= 1 && top >= reach;
        const rest = scrollTop === 0;
        r.toggleAttribute("data-sx-rest", rest);
        r.toggleAttribute("data-sx-under", top > 0.5);
        r.toggleAttribute("data-sx-c", done);
        // At rest nothing is under the card, yet as the page's top layer it would draw
        // over the first card below it: the strip would hide that card's top ring and the
        // card's own shadow would wash out its top. At rest the header stops just above
        // the next block, clear of the 1 px ring every card draws. Once the page moves,
        // every frame is as before.
        const clip = rest && r.hasAttribute("data-sx-ready") ? `inset(-100vmax -100vmax ${Math.min(0, 1 - below)}px -100vmax)` : "";
        if (clip !== clipped) {
          r.style.clipPath = clip;
          clipped = clip;
        }
        // A tray with nothing left to scroll has no scroll timeline, and the browser then
        // holds the fold where it last was: a page that lost its scroll room under a
        // folded card kept the card folded at its top, with no scroll left to open it.
        // That card rests open.
        if (Maker) r.toggleAttribute("data-sx-still", tray.scrollHeight <= tray.clientHeight);
        else held?.set(reach < 1 ? 0 : reduce?.matches ? (done ? 1 : 0) : Math.min(1, top / reach));
      };
      const onScroll = () => {
        if (!scrollFrame) scrollFrame = requestAnimationFrame(evaluate);
      };

      const release = () => {
        if (!root) return;
        releaseCard(root);
        root.removeAttribute("data-sx-root");
        tray.style.removeProperty("--sx-lift");
        tray.style.removeProperty("--sx-hs");
        tray.removeAttribute("data-sx-on");
        tray.removeAttribute("data-sx-hs");
        root = null;
      };

      const update = () => {
        frame = 0;
        if (!w.isConnected) return;
        // Only the page's own header sticks: the first one in the tray, sitting in a
        // box at least half the page's height (a gallery's sample headers never do).
        if (tray.querySelector(".bt-header:has(> .bt-header-zone)") !== w) return release();
        const { root: found, host } = findRoot(w, tray);
        const tall = !!host && host.offsetHeight >= Math.min(tray.scrollHeight * 0.5, tray.clientHeight) - 1;
        const grid = !!host && getComputedStyle(host).display.includes("grid");
        if (!host || !tall || grid) return release();
        if (root && root !== found) release();
        root = found;
        root.setAttribute("data-sx-root", "B");
        // A notice the page pins to the very top of the tray (offline) stays above the
        // header: the header pins under it.
        let lift = 0;
        for (const c of tray.children) {
          ro.observe(c); // a notice growing in, a page growing: measure again
          if (c.contains(w)) break;
          if (c instanceof HTMLElement && getComputedStyle(c).position === "sticky") lift += c.offsetHeight;
        }
        // Its own top edge, under any such notice (the stylesheet holds the air above it).
        if (lift) tray.style.setProperty("--sx-lift", `${lift}px`);
        else tray.style.removeProperty("--sx-lift");
        const shut = measure(root);
        if (tray.getAttribute("data-sx-on") !== "B") tray.setAttribute("data-sx-on", "B");
        const hs = String(Math.round(shut));
        // Whatever the page brings into view (a focus move, a section link) lands below
        // the pinned card, not under it: the shell's stylesheet reads these two measures.
        tray.style.setProperty("--sx-hs", `${hs}px`);
        // The pinned height as an attribute too, so the page's own pinned pieces follow it.
        if (tray.getAttribute("data-sx-hs") !== hs) tray.setAttribute("data-sx-hs", hs);
        follow();
        evaluate();
      };
      const schedule = () => {
        if (!frame) frame = requestAnimationFrame(update);
      };

      // The card changes height every scroll frame by design (its open height stays
      // reserved), so only the tray and the page around it are watched, never the card.
      const ro = new ResizeObserver(schedule);
      update();
      ro.observe(tray);
      // The page growing or shrinking (a list loads, a filter narrows it) changes how far
      // the tray can scroll.
      for (const page of tray.children) ro.observe(page);
      // Rows come and go (a notice, a status line, a tab count): re-measure.
      const mo = new MutationObserver(schedule);
      mo.observe(w, { childList: true, subtree: true });
      const trayMo = new MutationObserver(schedule);
      trayMo.observe(tray, { childList: true });
      const fonts = typeof document !== "undefined" ? document.fonts : undefined;
      fonts?.addEventListener?.("loadingdone", schedule);
      tray.addEventListener("scroll", onScroll, { passive: true });
      reduce?.addEventListener?.("change", onScroll);
      return () => {
        cancelAnimationFrame(frame);
        cancelAnimationFrame(scrollFrame);
        tray.removeEventListener("scroll", onScroll);
        reduce?.removeEventListener?.("change", onScroll);
        ro.disconnect();
        mo.disconnect();
        trayMo.disconnect();
        fonts?.removeEventListener?.("loadingdone", schedule);
        release();
      };
    };
    const tray = w.closest<HTMLElement>(".pg-tray");
    if (tray) return pin(tray);
    // A page streamed in behind a loading frame mounts while it still waits outside
    // the tray, and moves in when it is shown: the card pins once it is there.
    let unpin: (() => void) | undefined;
    const arrive = new MutationObserver(() => {
      const host = w.closest<HTMLElement>(".pg-tray");
      if (!host) return;
      arrive.disconnect();
      unpin = pin(host);
    });
    arrive.observe(document.body, { childList: true, subtree: true });
    return () => {
      arrive.disconnect();
      unpin?.();
    };
  }, [wrap]);

  return <span ref={stripRef} className="bt-header-strip" aria-hidden="true" />;
}
