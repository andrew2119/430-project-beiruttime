import type { ReactNode } from "react";
import { StatusChip, type ChipHue } from "./foundation/state";
import { cn } from "./utils";

/** The compatibility status badge: the foundation status chip, keeping the
 * `ui-badge` hook. */
function StatusBadge({ hue = "neutral", className, children }: { hue?: ChipHue; className?: string; children: ReactNode }) {
  return <StatusChip hue={hue} className={cn("ui-badge", className)}>{children}</StatusChip>;
}

export { StatusBadge };
