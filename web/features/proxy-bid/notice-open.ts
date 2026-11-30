import type { Locale } from '@beirut-time/i18n';

/** Where a notice may open in the site. A bare My buying address names no
 * record, so it opens Inbox, as any other address does. */
const NOTICE_PLACES = /^\/(prices|buying|watches|seller\/verification|operations\/verification)(\/|\?|$)/;
export function noticePlace(url:string,locale:Locale) { return NOTICE_PLACES.test(url)?`/${locale}${url}`:`/${locale}/inbox`; }

/** One turn for each press. An answer may move the person only while its press
 * is still the latest one and the card that took it has not been dropped. */
export function createTurns() {
  let latest=0;
  return {
    take() { const mine=++latest; return ()=>mine===latest; },
    drop() { latest++; },
  };
}
