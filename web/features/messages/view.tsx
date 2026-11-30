'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { MessageSquare } from 'lucide-react';
import type { Thread } from '@contracts/contracts-comms/messages';
import { AnimatedList, Badge, Button, ButtonLink, Card, CardHead, State } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { authenticatedRequest, refreshSession, signInHref, useSession } from '@/features/identity/session';
import { usePageRead } from '@/lib/page-speed/read';
import { AnswerArrival } from '@/lib/page-speed/arrival';
import { ApiError } from '@/lib/api/client';
import { base, threadRead } from './reads';
import { copy } from './copy';
import { ConversationView } from './conversation';
import { Loading, threadLine, threadTitle } from './shared';

/** The private route: restores the session, then shows the list or the one chosen conversation. */
export function MessagesPage({conversation,order}:{conversation?:string;order?:string}) {
  const session = useSession(), locale = useLocale(), t = copy[locale];
  const [restored,setRestored] = useState(false), [failed,setFailed] = useState(false), [attempt,setAttempt] = useState(0);
  useEffect(() => {
    if (session) return;
    let active = true;
    void refreshSession().then(() => { if (active) setRestored(true); }).catch(() => { if (active) { setRestored(true); setFailed(true); } });
    return () => { active = false; };
  }, [session, attempt]);
  const next = conversation ? `/messages?conversation=${encodeURIComponent(conversation)}` : order ? `/messages?order=${encodeURIComponent(order)}` : '/messages';
  return <PageFrame><PageHeader title={t.title} lead={t.intro}/><PageBody>
    {session ? conversation ? <ConversationView key={`${session.access_fingerprint}:${conversation}`} id={conversation} scope={session.access_fingerprint}/> : order ? <OpenOrder key={`${session.access_fingerprint}:${order}`} order={order} scope={session.access_fingerprint}/> : <ThreadList key={session.access_fingerprint} scope={session.access_fingerprint}/>
      : failed ? <State kind="error" title={t.unavailable} body={t.recovery}><Button raised onClick={() => { setFailed(false); setRestored(false); setAttempt(value => value + 1); }}>{t.retry}</Button></State>
      : !restored ? <Loading label={t.loading}/>
      : <State title={t.signIn} body={t.signBody}><ButtonLink raised href={signInHref(next, locale)}>{t.signInAction}</ButtonLink></State>}
  </PageBody></PageFrame>;
}

/** An order page links here; the message service opens that sale's conversation for either side. */
function OpenOrder({order,scope}:{order:string;scope:string}) {
  const locale = useLocale(), t = copy[locale], router = useRouter();
  const [problem,setProblem] = useState<'businessSeller'|'recovery'|null>(null), [attempt,setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    authenticatedRequest<Thread>(`${base}/threads`, {accessFingerprint:scope, method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({kind:'order', subject_id:order})})
      .then(thread => { if (active) router.replace(`/${locale}/messages?conversation=${encodeURIComponent(thread.id)}`); })
      .catch(error => { if (active) setProblem(error instanceof ApiError && error.code === 'unsupported' ? 'businessSeller' : 'recovery'); });
    return () => { active = false; };
  }, [order, scope, locale, router, attempt]);
  if (!problem) return <Loading label={t.opening}/>;
  return <State kind="error" title={t.openFailed} body={t[problem]}>
    {problem === 'recovery' && <Button raised onClick={() => { setProblem(null); setAttempt(value => value + 1); }}>{t.retry}</Button>}
    <ButtonLink raised variant="outline" href={`/${locale}/messages`}>{t.back}</ButtonLink>
  </State>;
}

function ThreadList({scope}:{scope:string}) {
  const locale = useLocale(), t = copy[locale];
  const [cursors,setCursors] = useState([0]);
  const list = usePageRead(threadRead(scope, cursors[cursors.length - 1]));
  const denied = list.error instanceof ApiError && [401,403,404].includes(list.error.status);
  if (denied) return <State kind="error" title={t.accountDenied} body={t.deniedBody}><Button raised busy={list.isFetching} onClick={() => void list.refetch()}>{t.retry}</Button></State>;
  if (list.isPending) return <Loading label={t.loading}/>;
  return <div className="messages-stack">
    {list.isError && <State kind="error" title={t.unavailable} body={t.recovery}><Button raised busy={list.isFetching} onClick={() => void list.refetch()}>{t.retry}</Button></State>}
    {list.data && <AnswerArrival view="messages">
      <AnimatedList scopeKey={scope} items={list.data.items} getKey={thread => thread.id} empty={cursors.length > 1 ? null : <Card><State title={t.empty} body={t.emptyBody}><ButtonLink raised href={`/${locale}/watches`}>{t.browse}</ButtonLink></State></Card>}>
        {thread => <Card className="messages-thread">
          <CardHead title={<bdi>{threadTitle(thread, t)}</bdi>} icon={MessageSquare} description={threadLine(thread, t)} status={thread.kind === 'order' ? <Badge>{t.order}</Badge> : undefined}
            actions={<ButtonLink raised href={`/${locale}/messages?conversation=${encodeURIComponent(thread.id)}`}>{t.open}</ButtonLink>}/>
        </Card>}
      </AnimatedList>
    </AnswerArrival>}
    {(cursors.length > 1 || list.data?.next_cursor != null) && <div className="messages-actions">
      {cursors.length > 1 && <Button raised onClick={() => setCursors(current => current.slice(0, -1))}>{t.newer}</Button>}
      {list.data?.next_cursor != null && <Button raised onClick={() => setCursors(current => [...current, list.data!.next_cursor!])}>{t.older}</Button>}
    </div>}
  </div>;
}
