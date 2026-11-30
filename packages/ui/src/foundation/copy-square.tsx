'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Button } from './button';
import { toast } from './toast-store';
import { cn } from '../utils';

/** How long the square holds its tick after a copy, long enough to see, short enough to copy again. */
export const COPIED_HOLD_MS = 1400;

/** Puts text on the clipboard. True when the browser took it; false when there is no
 * clipboard or the browser refused, so the caller can show the value instead. */
export async function copyText(value:string):Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return false;
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}

export type CopySquareProps = {
  /** The exact text that goes on the clipboard. */
  value:string;
  /** What the square copies, read by a screen reader: "Copy email address". */
  label:string;
  /** The notice after a copy: "Email address copied." */
  copiedMessage:string;
  /** The notice when the browser refuses: "Copying did not work." */
  failedMessage:string;
  /** A second line for the refusal notice; the value itself is a good choice, so it can still be read. */
  failedDescription?:string;
  className?:string;
};

/** A small square button beside a value that copies it: the copy mark turns to a green tick
 * for a moment and a notice confirms it, or a notice says the browser refused. */
export function CopySquare({value, label, copiedMessage, failedMessage, failedDescription, className}:CopySquareProps) {
  const notice = useId(), [copied, setCopied] = useState(false), timer = useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    clearTimeout(timer.current);
    if (await copyText(value)) {
      setCopied(true);
      timer.current = setTimeout(() => setCopied(false), COPIED_HOLD_MS);
      toast.success(copiedMessage, {id:notice});
    } else {
      setCopied(false);
      toast.error(failedMessage, {id:notice, description:failedDescription});
    }
  }
  return <Button raised variant="outline" size="icon-sm" aria-label={label} className={cn('bt-copy-square', className)}
    onClick={event => {event.stopPropagation(); void copy();}}>
    {copied ? <Check className="bt-copy-square-done" aria-hidden="true"/> : <Copy aria-hidden="true"/>}
  </Button>;
}
