import type { ComponentType, ReactNode } from 'react';
import { CircleAlert, Clock3, Inbox, Info, LockKeyhole } from 'lucide-react';
import { cn } from '../utils';

type Icon = ComponentType<{className?:string; 'aria-hidden'?:boolean|'true'}>;
type HeadingLevel = 2|3|4;
/** A state may stand in for a whole page, so it alone can carry the page's own heading. */
type StateHeadingLevel = 1|HeadingLevel;
const headingTag = {1:'h1', 2:'h2', 3:'h3', 4:'h4'} as const satisfies Record<StateHeadingLevel,string>;

/** What a card holds, which sets its inside: a summary of figures, a form,
 * a list of rows that run to its edges, a picture that fills its top, or an
 * empty place. With no kind it is the plain card. The surface, the radius
 * and the hairline edge stay one recipe for every kind. */
export type CardKind = 'summary'|'form'|'list'|'media'|'empty';
/** One surface: a single hairline ring, no border, the card padding pair. */
export function Card({children, className, as = 'div', kind, id, 'aria-label': label, 'aria-labelledby': labelledBy}: {children:ReactNode; className?:string; as?:'div'|'section'|'article'|'aside'; kind?:CardKind; id?:string; 'aria-label'?:string; 'aria-labelledby'?:string}) {
  const Surface = as;
  return <Surface id={id} aria-label={label} aria-labelledby={labelledBy} data-kind={kind} className={cn('bt-card', className)}>{children}</Surface>;
}

/** A calm fact beside the page: an icon and one or two lines of copy, never an accent stripe. */
export function Notice({children}:{children:ReactNode}) {
  return <div className="hx-notice buyer-notice"><span className="hx-notice-icon"><Info aria-hidden="true"/></span><div className="hx-notice-copy">{children}</div></div>;
}

/** The title row of a card: an optional icon tile, the title in the card
 * title role with an optional count and status chip, a description under it,
 * and the card's own actions at the end. */
export function CardHead({title, icon:Glyph, count, status, actions, description, headingLevel = 2, id, className}: {title:ReactNode; icon?:Icon; count?:ReactNode; status?:ReactNode; actions?:ReactNode; description?:ReactNode; headingLevel?:HeadingLevel; id?:string; className?:string}) {
  const Heading = headingTag[headingLevel];
  return <div className={cn('bt-card-head', className)}>
    {Glyph && <span className="bt-card-icon" aria-hidden="true"><Glyph aria-hidden="true"/></span>}
    <div className="bt-card-titles">
      <Heading id={id} className="bt-card-title">{title}{count != null && count !== false && <span className="bt-card-count">{count}</span>}{status}</Heading>
      {description != null && description !== false && <p className="bt-description bt-card-description">{description}</p>}
    </div>
    {actions != null && actions !== false && <div className="bt-card-end">{actions}</div>}
  </div>;
}

export type Fact = {label:ReactNode; value:ReactNode; key?:string};
/** A labelled field list: a fixed label column and a value column. A label
 * that is not plain text needs its own `key`; two facts never share one. */
export function Facts({items, className, 'aria-label': label}: {items:readonly Fact[]; className?:string; 'aria-label'?:string}) {
  const keys = new Set<string>();
  const rows = items.map(item => {
    const key = item.key ?? (typeof item.label === 'string' || typeof item.label === 'number' ? String(item.label) : undefined);
    if (key === undefined) throw new TypeError('A fact whose label is not plain text needs a key.');
    if (keys.has(key)) throw new TypeError(`Two facts share the key "${key}".`);
    keys.add(key);
    return {key, item};
  });
  return <dl className={cn('bt-facts', className)} aria-label={label}>
    {rows.map(({key, item}) => <div key={key} className="bt-fact"><dt className="bt-fact-label">{item.label}</dt><dd className="bt-fact-value">{item.value}</dd></div>)}
  </dl>;
}

export type ChipHue = 'green'|'orange'|'blue'|'pink'|'neutral';
/** A status named in words, with a hue dot; the words carry the meaning. A
 * label too long for its space ends in an ellipsis, so plain words are also
 * the label's hover text. */
function Chip({hue, tone, children, className}: {hue:ChipHue; tone?:BadgeTone; children:ReactNode; className?:string}) {
  const words = typeof children === 'string' || typeof children === 'number' ? String(children) : undefined;
  return <span className={cn('bt-badge', className)} data-hue={hue} data-tone={tone}><span className="bt-badge-dot" aria-hidden="true"/><span className="bt-badge-label" title={words}>{children}</span></span>;
}
/** A status written as words in running text or on a row: the word in its
 * own colour from the status palette after a dot of that colour, with no
 * pill behind it. The words carry the meaning; the colour only repeats it. */
export function StatusWord({hue = 'neutral', children, className}: {hue?:ChipHue; children:ReactNode; className?:string}) {
  const words = typeof children === 'string' || typeof children === 'number' ? String(children) : undefined;
  return <span className={cn('bt-status-word', className)} data-hue={hue}><span className="bt-status-word-dot" aria-hidden="true"/><span className="bt-status-word-label" title={words}>{children}</span></span>;
}
export function StatusChip({hue = 'neutral', children, className}: {hue?:ChipHue; children:ReactNode; className?:string}) {
  return <Chip hue={hue} className={className}>{children}</Chip>;
}
export type BadgeTone = 'neutral'|'success'|'warning'|'error';
const toneHue:Record<BadgeTone,ChipHue> = {neutral:'neutral', success:'green', warning:'orange', error:'pink'};
/** A status chip named by what the status means; the tone stays readable on
 * the chip as `data-tone`. */
export function Badge({children, tone = 'neutral', className}: {children:ReactNode; tone?:BadgeTone; className?:string}) {
  return <Chip hue={toneHue[tone]} tone={tone} className={className}>{children}</Chip>;
}
export { Badge as StatusBadge };

export type CardAction = {variant?:'default'|'outline'|'ghost'|'destructive'; size?:'default'|'sm'|'icon'|'icon-sm'; raised?:boolean};
export type CardActionProblem = 'second-primary'|'flat-action'|'large-secondary'|'destructive-action';
/** The action-row rule: at most one primary (with its own secondary beside
 * it, the raised pair), and every other action raised, neutral and small. The
 * destructive tone belongs to the confirm button of a delete, cancel or
 * withdraw window, never to a card row. */
export function auditCardActions(actions:readonly CardAction[]):CardActionProblem[] {
  const problems:CardActionProblem[] = [];
  let primaries = 0;
  actions.forEach((action,index) => {
    const variant = action.variant ?? 'default';
    if (!action.raised) {problems.push('flat-action');return;}
    if (variant === 'destructive') {problems.push('destructive-action');return;}
    if (variant === 'default') {primaries += 1;if (primaries > 1) problems.push('second-primary');return;}
    const pairedSecondary = index > 0 && (actions[index-1].variant ?? 'default') === 'default';
    if (!pairedSecondary && action.size !== 'sm' && action.size !== 'icon-sm') problems.push('large-secondary');
  });
  return problems;
}
/** The action row inside a card. `main` holds the raised pair; the rest
 * follow at the small neutral size. */
export function CardActions({main, children, className, 'aria-label': label}: {main?:ReactNode; children?:ReactNode; className?:string; 'aria-label'?:string}) {
  return <div className={cn('bt-card-actions', className)} role={label ? 'group' : undefined} aria-label={label}>{main}{children}</div>;
}

export type StateKind = 'empty'|'error'|'loading'|'locked';
const stateIcon:Record<StateKind,Icon> = {empty:Inbox, error:CircleAlert, loading:Clock3, locked:LockKeyhole};
/** An empty, failed, loading or locked section. A failure is always an alert;
 * a loading state, or any state marked `live`, is announced politely. */
export function State({title, body, children, kind = 'empty', icon, headingLevel = 2, className, live = false}: {title:ReactNode; body?:ReactNode; children?:ReactNode; kind?:StateKind; icon?:Icon; headingLevel?:StateHeadingLevel; className?:string; live?:boolean}) {
  const Glyph = icon ?? stateIcon[kind], Heading = headingTag[headingLevel];
  return <section className={cn('bt-state', className)} data-kind={kind} role={kind === 'error' ? 'alert' : kind === 'loading' || live ? 'status' : undefined} aria-busy={kind === 'loading' ? true : undefined}>
    <span className="bt-state-icon" aria-hidden="true"><Glyph aria-hidden="true"/></span>
    <div className="bt-state-copy"><Heading className="bt-state-title">{title}</Heading>{body != null && body !== false && body !== '' && <p className="bt-state-body">{body}</p>}</div>
    {children != null && children !== false && <div className="bt-state-actions">{children}</div>}
  </section>;
}

export function Skeleton({size = 'text', className}: {size?:'text'|'title'|'avatar'|'card'; className?:string}) {return <span aria-hidden="true" className={cn('bt-skeleton bt-placeholder', className)} data-size={size}/>;}
/** A loading row that reserves the picture's slot and two lines of copy. */
export function RowSkeleton({media = 'avatar', className}: {media?:'avatar'|'avatar-square'|'cover'|'none'; className?:string}) {
  return <div className={cn('bt-row-skeleton', className)} data-media={media} aria-hidden="true">
    {media !== 'none' && <span className="bt-row-skeleton-media bt-placeholder"/>}
    <span className="bt-row-skeleton-copy"><span className="bt-row-skeleton-line bt-placeholder"/><span className="bt-row-skeleton-line bt-placeholder" data-line="detail"/></span>
  </div>;
}
