"use client";

import * as React from "react";
import { CheckBox, type CheckBoxProps } from "./foundation/fields";
import { cn } from "./utils";

/** The older labelled checkbox, kept for pages awaiting rebuild. It draws the one shared box
 * of the foundation beside its words, and keeps the `ui-check` hook those pages style. */
function Checkbox({
  className,
  children,
  id, name, value, checked, defaultChecked, onChange, disabled, required, readOnly,
  "aria-label": label, "aria-describedby": describedBy, "aria-invalid": invalid,
}: Omit<CheckBoxProps, "kind" | "compact"> & {
  className?: string;
  /** The visible label; it also names the input for assistive technology. */
  children: React.ReactNode;
}) {
  return (
    <label className={cn("bt-check-row ui-check", className)}>
      <CheckBox kind="checkbox" compact id={id} name={name} value={value} checked={checked}
        defaultChecked={defaultChecked} onChange={onChange} disabled={disabled} required={required} readOnly={readOnly}
        aria-label={label} aria-describedby={describedBy} aria-invalid={invalid} />
      <span className="ui-check-label">{children}</span>
    </label>
  );
}

export { Checkbox };
