import { LandingRedirect } from '@/shell/foundation/landing';

/** The bare address has no page of its own: it shows the shared loading frame
 * until the landing rule answers, then replaces itself with the person's landing
 * page in the reader's language. */
export default function Home() {
  return <LandingRedirect/>;
}
