import { sendGuestToWatches } from '@/shell/foundation/front-door';
import { LandingRedirect } from '@/shell/foundation/landing';

/** The bare address has no page of its own. The server sends a guest to Watches;
 * anyone it cannot answer for sees the shared loading frame until the landing
 * rule does, then lands on their own page in the reader's language. */
export default async function Home() {
  await sendGuestToWatches();
  return <LandingRedirect/>;
}
