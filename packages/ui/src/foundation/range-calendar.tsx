'use client';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState, type KeyboardEvent } from 'react';
import { cn } from '../utils';
import { Button } from './button';

type Locale = 'en' | 'ar';

/** The words a range calendar says, in the page's language. */
export type RangeCalendarMessages = {
  previous: string;
  next: string;
  /** Said before any day is picked. */
  pickFirst: string;
  /** Said after the first day, while the last one is still to come. */
  pickLast: string;
  /** How many days a picked range holds, counting both ends. */
  days: (count: number) => string;
};

const DAY = 86_400_000;
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A calendar day ("2026-12-05") as the start of that day in UTC, or null when it is not a real day. */
export function dayTime(day: string): number | null {
  const match = ISO_DAY.exec(day);
  if (!match) return null;
  const time = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return new Date(time).toISOString().slice(0, 10) === day ? time : null;
}
const dayOf = (time: number) => new Date(time).toISOString().slice(0, 10);
/** The day a number of days away. */
export const addDays = (day: string, count: number) => dayOf((dayTime(day) ?? 0) + count * DAY);
/** The month ("2026-12") a number of months away. */
export function shiftMonth(month: string, count: number): string {
  const [year, index] = month.split('-').map(Number);
  return dayOf(Date.UTC(year, index - 1 + count, 1)).slice(0, 7);
}
/** Six whole weeks from the Sunday on or before the first of the month: always 42 days, so a month change never moves what is under the grid. */
export function monthCells(month: string): string[] {
  const first = dayTime(`${month}-01`) ?? 0;
  const start = first - new Date(first).getUTCDay() * DAY;
  return Array.from({ length: 42 }, (_, index) => dayOf(start + index * DAY));
}
/** The two ends of a range, earliest first. */
export const ordered = (a: string, b: string): [string, string] => (a <= b ? [a, b] : [b, a]);
/** How many days a range holds, counting both ends. */
export const daysBetween = (from: string, to: string) => Math.round(((dayTime(to) ?? 0) - (dayTime(from) ?? 0)) / DAY) + 1;

const formats = new Map<string, Intl.DateTimeFormat>();
function format(locale: Locale, options: Intl.DateTimeFormatOptions) {
  const key = `${locale}:${JSON.stringify(options)}`;
  let found = formats.get(key);
  if (!found) {
    found = new Intl.DateTimeFormat(locale === 'ar' ? 'ar' : 'en-US', { ...options, timeZone: 'UTC', calendar: 'gregory', numberingSystem: locale === 'ar' ? 'arab' : 'latn' });
    formats.set(key, found);
  }
  return found;
}
const write = (day: string, locale: Locale, options: Intl.DateTimeFormatOptions) => format(locale, options).format(dayTime(day) ?? 0);
const SHORT: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' };
const FULL: Intl.DateTimeFormatOptions = { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' };

/** What the line under the grid says: what to pick next, or the picked range and its length. */
export function readout(locale: Locale, messages: RangeCalendarMessages, pending: string | null, from: string, to: string): string {
  if (pending) return `${write(pending, locale, SHORT)} - ${messages.pickLast}`;
  if (dayTime(from) === null || dayTime(to) === null) return messages.pickFirst;
  const days = messages.days(daysBetween(from, to));
  return from === to ? `${write(from, locale, SHORT)} · ${days}` : `${write(from, locale, SHORT)} - ${write(to, locale, SHORT)} · ${days}`;
}

const MOVES: Record<string, number> = { ArrowUp: -7, ArrowDown: 7, ArrowLeft: -1, ArrowRight: 1 };

/**
 * A month grid for picking a first and a last day. The first press starts the range and the second ends it, in
 * either order; until then the band follows the pointer and the keyboard. Weeks start on Sunday and the grid always
 * holds six of them. A new month slides in from the side it came from.
 */
export function RangeCalendar({ label, from, to, onPick, today, min, locale = 'en', messages, className }: {
  /** The calendar's name, read before its days. */
  label: string;
  /** The first picked day, as "2026-12-05", or empty. */
  from: string;
  /** The last picked day, as "2026-12-12", or empty. */
  to: string;
  /** Called with both days, earliest first, once the second one is pressed. */
  onPick: (from: string, to: string) => void;
  /** Today, as "2026-11-30", in the time zone the days belong to. */
  today: string;
  /** The earliest day that can be picked. */
  min?: string;
  locale?: 'en' | 'ar';
  messages: RangeCalendarMessages;
  className?: string;
}) {
  const [month, setMonth] = useState(() => (dayTime(from) !== null ? from : today).slice(0, 7));
  const [slide, setSlide] = useState<'next' | 'previous' | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const cells = monthCells(month);
  const picked = dayTime(from) !== null && dayTime(to) !== null;
  const [start, end] = pending ? ordered(pending, preview ?? pending) : picked ? ordered(from, to) : ['', ''];
  const tabStop = [focus, pending, from, today].find(day => day && cells.includes(day) && day.startsWith(month) && !(min && day < min))
    ?? cells.find(day => day.startsWith(month) && !(min && day < min)) ?? cells[0];

  function turn(count: number) {
    setSlide(count > 0 ? 'next' : 'previous');
    setMonth(shiftMonth(month, count));
  }
  function moveTo(day: string, grid: HTMLElement | null) {
    if (min && day < min) return;
    const target = day.slice(0, 7);
    if (target !== month) { setSlide(target > month ? 'next' : 'previous'); setMonth(target); }
    setFocus(day);
    if (pending) setPreview(day);
    // The new month draws first; the day takes focus once it is there.
    requestAnimationFrame(() => grid?.querySelector<HTMLButtonElement>(`[data-day="${day}"]`)?.focus());
  }
  function press(day: string) {
    if (!pending) { setPending(day); setPreview(day); return; }
    const [first, last] = ordered(pending, day);
    setPending(null); setPreview(null);
    onPick(first, last);
  }
  function key(event: KeyboardEvent<HTMLButtonElement>, day: string) {
    const grid = event.currentTarget.closest<HTMLElement>('.bt-calendar');
    let step = MOVES[event.key];
    if (step !== undefined && Math.abs(step) === 1 && locale === 'ar') step = -step;
    const weekday = new Date(dayTime(day) ?? 0).getUTCDay();
    if (event.key === 'Home') step = -weekday;
    if (event.key === 'End') step = 6 - weekday;
    if (event.key === 'PageUp' || event.key === 'PageDown') {
      const next = `${shiftMonth(day.slice(0, 7), event.key === 'PageUp' ? -1 : 1)}-${day.slice(8)}`;
      step = daysBetween(day, dayTime(next) !== null ? next : `${next.slice(0, 7)}-28`) - 1;
    }
    if (event.key === 'Escape' && pending) { event.preventDefault(); setPending(null); setPreview(null); return; }
    if (step === undefined) return;
    event.preventDefault();
    moveTo(addDays(day, step), grid);
  }

  return (
    <div role="group" aria-label={label} className={cn('bt-calendar', className)} data-pending={pending ? '' : undefined}>
      <div className="bt-calendar-head">
        <Button variant="ghost" size="icon-sm" aria-label={messages.previous} disabled={!!min && shiftMonth(month, -1) < min.slice(0, 7)} onClick={() => turn(-1)}>
          {locale === 'ar' ? <ChevronRight aria-hidden /> : <ChevronLeft aria-hidden />}
        </Button>
        <p className="bt-calendar-title" aria-live="polite">{write(`${month}-01`, locale, { month: 'long', year: 'numeric' })}</p>
        <Button variant="ghost" size="icon-sm" aria-label={messages.next} onClick={() => turn(1)}>
          {locale === 'ar' ? <ChevronLeft aria-hidden /> : <ChevronRight aria-hidden />}
        </Button>
      </div>
      <table className="bt-calendar-grid" role="grid" aria-label={write(`${month}-01`, locale, { month: 'long', year: 'numeric' })}>
        <thead>
          <tr>{cells.slice(0, 7).map(day => <th key={day} scope="col" abbr={write(day, locale, { weekday: 'long' })}>{write(day, locale, { weekday: 'narrow' })}</th>)}</tr>
        </thead>
        <tbody key={month} data-slide={slide ?? undefined}>
          {Array.from({ length: 6 }, (_, week) => <tr key={week}>{cells.slice(week * 7, week * 7 + 7).map(day => {
            const inside = !!start && day >= start && day <= end;
            const edge = day === start || day === end;
            return <td key={day} data-band={inside && start !== end ? '' : undefined} data-start={inside && day === start ? '' : undefined} data-end={inside && day === end ? '' : undefined}>
              <button type="button" className="bt-calendar-day" data-day={day}
                tabIndex={day === tabStop ? 0 : -1}
                disabled={!!min && day < min}
                aria-label={write(day, locale, FULL)}
                aria-pressed={inside && edge}
                aria-current={day === today ? 'date' : undefined}
                data-outside={day.startsWith(month) ? undefined : ''}
                onClick={() => press(day)}
                onKeyDown={event => key(event, day)}
                onPointerEnter={() => { if (pending) setPreview(day); }}
                onFocus={() => { setFocus(day); if (pending) setPreview(day); }}>
                {write(day, locale, { day: 'numeric' })}
              </button>
            </td>;
          })}</tr>)}
        </tbody>
      </table>
      <p className="bt-calendar-readout" aria-live="polite">{readout(locale, messages, pending, from, to)}</p>
    </div>
  );
}
