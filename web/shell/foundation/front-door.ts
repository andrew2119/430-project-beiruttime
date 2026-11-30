import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { getLocale } from '@/shell/locale';

/** The cookie that keeps a person signed in. */
const SESSION_COOKIE = 'bt_refresh';

/**
 * The server half of the front door: a visitor who carries no session is a
 * guest, and the bare address answers with the redirect to Watches itself, so
 * it leads there before any script runs. The session cookie is not sent when
 * the visit starts on another site, so such a visit is left for the browser to
 * answer, as is every visit that carries a session.
 */
export async function sendGuestToWatches() {
  const [jar, sent] = await Promise.all([cookies(), headers()]);
  if (jar.get(SESSION_COOKIE) || sent.get('sec-fetch-site') === 'cross-site') return;
  redirect(`/${await getLocale()}/watches`);
}
