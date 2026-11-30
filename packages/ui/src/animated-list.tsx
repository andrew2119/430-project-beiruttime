"use client";

import type { ReactNode } from "react";
import { AnimatedList as FoundationList } from "./foundation/animated-list";
import type { ListKey } from "./foundation/list-model";
import { cn } from "./utils";

export type { ListKey };

/** The compatibility list: the foundation list under one fixed scope, with no
 * list roles of its own (a caller that wants them passes `role="list"` and
 * names its items), the `pg-list` hook page sheets select, and `grid` laying
 * rows out as cells of the caller's own grid. */
export function AnimatedList<T>({ items, getKey, children, as = "div", grid = false, className, empty, enters, id, role, "aria-label": label, "aria-labelledby": labelledBy }: {
  items: readonly T[];
  getKey: (item: T) => ListKey;
  children: (item: T, index: number) => ReactNode;
  as?: "div" | "section";
  /** The container is a card grid: each row stretches its card to the row. */
  grid?: boolean;
  className?: string;
  empty?: ReactNode;
  /** Asked when a key mounts after the first render, or comes back while its
   *  exit still plays: should this row enter? Without it no row enters. */
  enters?: (item: T, shownBefore: boolean) => boolean;
  id?: string;
  role?: "list" | "group" | "region" | "feed";
  "aria-label"?: string;
  "aria-labelledby"?: string;
}) {
  return (
    <FoundationList scopeKey="list" items={items} getKey={getKey} enters={enters} as={as} flow={grid ? "grid" : undefined} semantics="none" role={role} id={id} aria-label={label} aria-labelledby={labelledBy} className={cn("pg-list", className)} empty={empty == null || empty === false ? undefined : <div className={cn(grid && "col-span-full")}>{empty}</div>}>
      {children}
    </FoundationList>
  );
}
