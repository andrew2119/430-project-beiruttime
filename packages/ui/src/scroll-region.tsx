"use client";

import type { ReactNode } from "react";
import { ScrollRegion as FoundationScrollRegion } from "./foundation/layout";

/** A named, keyboard-reachable viewport for charts and wide department tables. */
export function ScrollRegion({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return <FoundationScrollRegion label={label} axis="horizontal" className={className}>{children}</FoundationScrollRegion>;
}
