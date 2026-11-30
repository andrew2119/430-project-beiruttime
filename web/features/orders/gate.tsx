'use client';
import type { ReactNode } from 'react';
import { Button, ButtonLink, RowSkeleton, State } from '@beirut-time/ui/foundation';
import { ApiError } from '@/lib/api/client';
import { useLocale } from '@/shell/locale-context';
import { refreshSession, signInHref, useSession, useSessionState } from '@/features/identity/session';
import { copy } from './copy';

export type Session = NonNullable<ReturnType<typeof useSession>>;

export function SignedIn({next,children}:{next:string;children:(session:Session)=>ReactNode}) {
  const session=useSession(),state=useSessionState(),locale=useLocale(),t=copy[locale];
  if(session)return <>{children(session)}</>;
  if(state==='restoring')return <State kind="loading" title={t.loading} body={t.signInBody}><RowSkeleton/></State>;
  if(state==='unavailable')return <State kind="error" title={t.unavailable} body={t.unavailableBody}><Button raised onClick={()=>{void refreshSession().catch(()=>{});}}>{t.retry}</Button></State>;
  return <State title={t.signIn} body={t.signInBody}><ButtonLink raised href={signInHref(next,locale)}>{t.signInAction}</ButtonLink></State>;
}
/** A refusal cannot be fixed by asking again, so it offers the way back instead. */
export function ReadFailed({error,retry}:{error:unknown;retry:()=>void}) {
  const locale=useLocale(),t=copy[locale];
  return error instanceof ApiError&&[401,403,404].includes(error.status)
    ?<State kind="error" title={t.denied} body={t.deniedBody}><ButtonLink raised variant="outline" href={`/${locale}/orders`}>{t.all}</ButtonLink></State>
    :<State kind="error" title={t.unavailable} body={t.unavailableBody}><Button raised onClick={retry}>{t.retry}</Button></State>;
}
