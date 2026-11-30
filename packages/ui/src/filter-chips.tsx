"use client";

import type { ReactNode } from "react";
import { X } from "lucide-react";
import { AnimatedList } from "./foundation/animated-list";
import { Button } from "./button";
import { Button as FoundationButton } from "./foundation/button";
import { cn } from "./utils";

/**
 * FilterChips - the line above a filtered list: the count, one chip per active filter (each with its own remove),
 * and Clear all, on one fixed-height line (two fixed rows on a phone), so the
 * list below never jumps as filters come and go. Chips enter and leave through
 * the foundation list; Clear all is a raised neutral small button that keeps
 * its place and only fades in while anything narrows the list.
 */

export type FilterChip = { key: string; label: string };

/** The accessible name of a chip's remove button. */
export function chipRemoveLabel(label: string): string {
  return `Remove filter: ${label}`;
}

/** Clear all is offered while a chip is on or something else narrows the list. */
export function isNarrowed(chips: readonly FilterChip[], alsoNarrowed = false): boolean {
  return chips.length > 0 || alsoNarrowed;
}

export function FilterChips({
  chips,
  onRemove,
  onClearAll,
  count,
  alsoNarrowed = false,
  busy = false,
  className,
  labels,
}: {
  labels: { activeFilters: string; clearAll: string; remove: (label: string) => string };
  chips: readonly FilterChip[];
  onRemove: (key: string) => void;
  onClearAll: () => void;
  /** The count on the left, announced politely as it changes. */
  count: ReactNode;
  /** Something without a chip (a search box) also narrows the list. */
  alsoNarrowed?: boolean;
  /** A new result is loading while the previous one stays on screen. */
  busy?: boolean;
  className?: string;
}) {
  const narrowed = isNarrowed(chips, alsoNarrowed);
  return (
    <div
      className={cn("ui-filter-line", className)}
      data-narrowed={narrowed ? "" : undefined}
      aria-busy={busy || undefined}
    >
      <p className="ui-filter-line-count" aria-live="polite">
        {count}
      </p>
      <AnimatedList
        scopeKey="filter-chips"
        items={chips}
        getKey={(chip) => chip.key}
        enters={() => true}
        flow="inline"
        semantics="none"
        className="ui-filter-chips"
        role="group"
        aria-label={labels.activeFilters}
      >
        {(chip) => (
          <span className="ui-filter-chip">
            {chip.label}
            <FoundationButton
              raised
              variant="ghost"
              size="icon-sm"
              className="ui-filter-chip-x"
              aria-label={labels.remove(chip.label)}
              onClick={() => onRemove(chip.key)}
            >
              <X aria-hidden />
            </FoundationButton>
          </span>
        )}
      </AnimatedList>
      <span className="ui-filter-clear bt-filter-clear" data-show={narrowed ? "" : undefined} aria-hidden={narrowed ? undefined : true} inert={narrowed ? undefined : true}>
        <Button type="button" chonk variant="outline" size="sm" onClick={onClearAll}>
          {labels.clearAll}
        </Button>
      </span>
    </div>
  );
}
