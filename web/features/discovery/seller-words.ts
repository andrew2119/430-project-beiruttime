const ARABIC = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/, LATIN = /[A-Za-z]/;

/**
 * Whether something the seller typed is only in the other language’s script, so the page can say
 * that the seller’s words are shown as written. A Latin brand name inside Arabic text does not count.
 */
export function shownAsWritten(words: readonly (string | null | undefined)[], locale: 'en' | 'ar') {
  const [other, own] = locale === 'ar' ? [LATIN, ARABIC] : [ARABIC, LATIN];
  return words.some(word => Boolean(word) && other.test(word!) && !own.test(word!));
}
