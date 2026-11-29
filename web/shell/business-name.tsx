'use client';
import { useLocale } from './locale-context';
import type { Locale } from '@/lib/i18n';

/**
 * The real businesses the demo records present, each by the name stored for it. The site has no tie
 * to them, so every screen that prints one of these names says so. A site that holds none of these
 * records shows no note. A business added to the demo records is added here under the same name.
 */
const PRESENTED: ReadonlySet<string> = new Set([
  'A&S Chronora', 'Atamian', 'Avant Watch Gallery', 'Boutique961', 'Cartier boutique, AISHTI by the Sea', 'Chronaq',
  'H.G. Yessayan & Co.', 'Maison Cadrans', 'Maison Tabbah', 'Mouawad', 'Tedoro', 'Watch Me Lebanon',
]);
const NOTE = { en: 'Demo profile, not affiliated', ar: 'ملف تجريبي، بلا ارتباط رسمي' } as const;

type Name = string | null | undefined;

/** True for a name that carries the note, so a screen can drop its own general sample line there. */
export const hasBusinessNote = (name: Name) => !!name && PRESENTED.has(name.trim());

/**
 * For places that take plain text only, such as a choice in a list or a short message.
 * `stored` is the name on record when the printed one is a translation of it.
 */
export function businessLabel(name: string, locale: Locale, stored: string = name) {
  return hasBusinessNote(stored) ? `${name} (${NOTE[locale]})` : name;
}

/** The note on its own line, for a name printed inside a sentence. */
export function BusinessNote({ name }: { name: Name }) {
  const locale = useLocale();
  return hasBusinessNote(name) ? <small className="bt-micro bt-demo-business">{NOTE[locale]}</small> : null;
}

/** A business or seller name as a heading, with its note under it. */
export function BusinessName({ name, as: Heading = 'h2', className }: { name: string; as?: 'h2' | 'h3'; className?: string }) {
  return <><Heading className={className}><bdi>{name}</bdi></Heading><BusinessNote name={name}/></>;
}
