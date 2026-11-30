'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { MessageSquare } from 'lucide-react';
import type { Thread } from '@contracts/contracts-comms/messages';
import { Button, ButtonLink, Card, CardHead } from '@beirut-time/ui/foundation';
import type { SlotContext } from '@/registry-types';
import { ApiError } from '@/lib/api/client';
import { authenticatedRequest, signInHref, useSession } from '@/features/identity/session';
import { base } from './reads';
import { copy } from './copy';

type Problem = 'ownListing'|'businessSeller'|'notOpen'|'contactDenied'|'contactFailed';

function problemOf(error:unknown):Problem {
  if (!(error instanceof ApiError)) return 'contactFailed';
  if (error.code === 'own_listing') return 'ownListing';
  if (error.code === 'unsupported') return 'businessSeller';
  if (error.code === 'unavailable' && error.status === 409 || error.status === 404) return 'notOpen';
  return error.status === 403 ? 'contactDenied' : 'contactFailed';
}

/** Watch detail supplies its listing id; the message service decides who may talk about it. */
export default function MessageSellerSlot({locale,resourceId}:SlotContext) {
  const t = copy[locale], session = useSession(), router = useRouter();
  const [busy,setBusy] = useState(false), [problem,setProblem] = useState<Problem|null>(null);
  if (!resourceId) return null;
  const open = async () => {
    setBusy(true); setProblem(null);
    try {
      const thread = await authenticatedRequest<Thread>(`${base}/threads`, {accessFingerprint:session!.access_fingerprint, method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({kind:'listing', subject_id:resourceId})});
      router.push(`/${locale}/messages?conversation=${encodeURIComponent(thread.id)}`);
    } catch (error) { setProblem(problemOf(error)); setBusy(false); }
  };
  return <Card className="messages-slot"><CardHead title={t.contact} icon={MessageSquare} description={t.contactBody}/>
    {problem && <p role="status" className="notice">{t[problem]}</p>}
    <div className="messages-actions">{session
      ? problem !== 'ownListing' && problem !== 'businessSeller' && <Button raised busy={busy} onClick={() => void open()}>{t.contact}</Button>
      : <ButtonLink raised href={signInHref(`/watches/${encodeURIComponent(resourceId)}`, locale)}>{t.contactSignIn}</ButtonLink>}</div>
  </Card>;
}
