"use client";

import type { ReactNode } from "react";
import { ScrollRegion } from "./foundation/layout";
import { cn } from "./utils";

/** Which edges of a scroll area have more rows past them. */
export type ScrollEdge = "none" | "top" | "bottom" | "both";

/** Whether the box can still move that way (a key that cannot is left to the page). */
export function canScrollBoxMove(area: HTMLElement, [down, across]: [number, number]): boolean {
  if (down > 0) return area.scrollTop + area.clientHeight < area.scrollHeight - 1;
  if (down < 0) return area.scrollTop > 0;
  // RTL engines expose negative physical offsets: arrows still move physically.
  if (getComputedStyle(area).direction === "rtl") {
    return across > 0 ? area.scrollLeft < -1 : area.scrollLeft > area.clientWidth - area.scrollWidth + 1;
  }
  if (across > 0) return area.scrollLeft + area.clientWidth < area.scrollWidth - 1;
  return area.scrollLeft > 0;
}

/** A list inside a box on a page: the foundation scroll region in both
 * directions, whose height is the `--scroll-box-max` its section sets
 * (about seven rows when unset). */
export function ScrollBox({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return <ScrollRegion label={label} axis="both" className={cn("bt-scroll-box", className)}>{children}</ScrollRegion>;
}
