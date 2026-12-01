import { sendGuestToWatches } from '@/shell/foundation/front-door';
import { LandingRedirect } from '@/shell/foundation/landing';
import type { Metadata } from 'next';
import { getLocale } from '@/shell/locale';

/** The page a guest is sent to names the tab while the redirect runs. */
export async function generateMetadata():Promise<Metadata> {
  return {title:{absolute:(await getLocale())==='ar'?'الساعات · بيروت تايم':'Watches · Beirut Time'}};
}

/** The bare address has no page of its own. The server sends a guest to Watches;
 * anyone it cannot answer for sees the shared loading frame until the landing
 * rule does, then lands on their own page in the reader's language. */
export default async function Home() {
  await sendGuestToWatches();
  return <LandingRedirect/>;
}
