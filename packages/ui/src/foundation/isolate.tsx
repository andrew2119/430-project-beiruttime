import type { ReactNode } from 'react';

/**
 * A reference shown exactly as written, left to right, in a sentence of either
 * direction: an order number, an id, a model or reference code, an email address.
 */
export function Verbatim({ children, className }: {
  /** The reference, exactly as it is stored. */
  children: ReactNode;
  className?: string;
}) {
  return <bdi dir="ltr" className={className ? `bt-ltr ${className}` : 'bt-ltr'} data-verbatim="">{children}</bdi>;
}

/** A formatted number, price or time kept whole, in the page's own direction and digits. */
export function Figure({ children, className }: {
  /** The number already written by formatMoney, formatAmount or formatNumber. */
  children: ReactNode;
  className?: string;
}) {
  return <span className={className ? `bt-figure ${className}` : 'bt-figure'}>{children}</span>;
}

/** Verbatim for a place that takes only a string, such as a title or a toast. */
export function verbatim(text: string): string {
  return text ? `⁦${text}⁩` : '';
}

/** A person's own words (a name, a title they typed) set apart inside a string, in whichever direction they were written. */
export function ownWords(text: string): string {
  return text ? `⁨${text}⁩` : '';
}
