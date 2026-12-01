import { cn } from '../utils';

export type MiddleKind = 'email'|'file';
/** Where the kept end begins: the last "@" of an email, the last "." of a
 * file name. A value without the mark, or with it first, is one part. */
export function splitMiddle(text:string, kind:MiddleKind):[head:string, tail:string] {
  const at = kind === 'email' ? text.lastIndexOf('@') : text.lastIndexOf('.');
  return at > 0 ? [text.slice(0,at), text.slice(at)] : [text, ''];
}
/** One line of an email address or a file name whose start shrinks behind an
 * ellipsis while its end stays whole. The text itself is never cut, so a
 * screen reader, find in page and a copy all get the whole value, and a
 * pointer reads it whole as the hover text. */
export function MiddleTruncate({text, kind, className}: {text:string; kind:MiddleKind; className?:string}) {
  const [head, tail] = splitMiddle(text, kind);
  return <span className={cn('bt-middle-truncate', className)} dir="ltr" title={text} data-verbatim="">
    <span className="bt-middle-truncate-head">{head}</span>
    {tail && <span className="bt-middle-truncate-tail">{tail}</span>}
  </span>;
}
