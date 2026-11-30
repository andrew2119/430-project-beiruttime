"use client";

import * as React from "react";
import { CheckBox } from "./foundation/fields";
import { cn } from "./utils";

/** The older labelled checkbox, kept for pages awaiting rebuild. It draws the one shared box
 * of the foundation beside its words, and keeps the `ui-check` hook those pages style. */
function Checkbox({
  className,
  children,
  ...props
}: Omit<React.ComponentProps<"input">, "type" | "role" | "className" | "children"> & {
  className?: string;
  /** The visible label; it also names the input for assistive technology. */
  children: React.ReactNode;
}) {
  return (
    <label className={cn("bt-check-row ui-check", className)}>
      <CheckBox kind="checkbox" compact {...props} />
      <span className="ui-check-label">{children}</span>
    </label>
  );
}

export { Checkbox };
