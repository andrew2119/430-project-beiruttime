"use client";

import * as React from "react";
import { typedKeyboard } from "./foundation/fields";
import { cn } from "./utils";

/** The older bare input. Pages draw their text fields with the foundation `Input`, which owns
 * the label, help line and error line; this bare one stays only for the select menu's filter box
 * and for pages still moving off it. It asks the phone for the same keyboard as the foundation
 * field (an identifier keyboard for email and link fields, the search key on a search field) and
 * keeps the `ui-input` hook those pages style.
 * @deprecated Use `Input` from `@beirut-time/ui/foundation` on a page. */
function Input({ className, type, identifier, ...props }: React.ComponentProps<"input"> & {
  /** A handle, link, email, reference or code: no capital, autocorrect or spelling marks. */
  identifier?: boolean;
}) {
  return <input type={type} {...typedKeyboard(type, identifier)} className={cn("ui-input", className)} {...props} />;
}

export { Input };
