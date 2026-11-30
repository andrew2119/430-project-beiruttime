'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Command, Message, Receipt } from '@contracts/contracts-comms/messages';
import { Button, ButtonLink, Card, CardHead, Dialog, DialogContent, formatDateTime, formatNumber, State, Textarea } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { authenticatedRequest } from '@/features/identity/session';
import { usePageRead } from '@/lib/page-speed/read';
import { AnswerArrival } from '@/lib/page-speed/arrival';
import { ApiError } from '@/lib/api/client';
import { conversationRead, deliveryRead, MESSAGE_PAGE, statusRead, threadPath } from './reads';
import { copy, type Copy } from './copy';
import { PendingCommand, type Transport } from './operation';
import { preparePhoto, ProtectedPhoto } from './photo';
import { Loading, threadLine, threadTitle } from './shared';

const REFRESH_MS = 15000;
type Extra = {body?:string; target?:string; sequence?:number; photo?:Blob};
type Notice = 'saved'|'changed'|'supportRequired'|'badPhoto'|'refused';

function refusal(error:ApiError):Notice {
  if (error.code === 'revision') return 'changed';
  if (error.code === 'support_required') return 'supportRequired';
  if (error.code === 'unsafe_photo') return 'badPhoto';
  return 'refused';
}

export function ConversationView({id,scope}:{id:string;scope:string}) {
  const locale = useLocale(), t = copy[locale];
  // `from` is a chosen earlier page; without one the view follows the newest messages.
  const [from,setFrom] = useState<number|null>(null), [newest,setNewest] = useState(0);
  const cursor = from ?? newest;
  const read = usePageRead(conversationRead(scope, id, cursor));
  const status = usePageRead(statusRead(scope, id));
  const [draft,setDraft] = useState(''), [photo,setPhoto] = useState<{name:string;file:File}|null>(null), [delivery,setDelivery] = useState('');
  const [busy,setBusy] = useState(false), [uncertain,setUncertain] = useState(false), [notice,setNotice] = useState<Notice|null>(null);
  const [asking,setAsking] = useState<{kind:'report'|'appeal';sequence:number}|null>(null), [reason,setReason] = useState(''), [blocking,setBlocking] = useState(false);
  const [checked,setChecked] = useState(0);
  const pending = useRef<{command:PendingCommand;transport:Transport}|null>(null), file = useRef<HTMLInputElement>(null);

  const total = read.data?.total;
  // Adjusted while rendering: a longer conversation moves the newest page before anything is painted.
  if (total !== undefined && newest !== Math.max(0, total - MESSAGE_PAGE)) setNewest(Math.max(0, total - MESSAGE_PAGE));
  const {refetch:refetchRead} = read, {refetch:refetchStatus} = status;
  // Delivery contacts are read below; each refresh asks them again too.
  const refresh = useCallback(() => { setChecked(value => value + 1); return Promise.all([refetchStatus(), refetchRead()]); }, [refetchRead, refetchStatus]);
  useEffect(() => {
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const attempt = async () => {
    const operation = pending.current;
    if (!operation) return;
    setBusy(true); setNotice(null); setUncertain(false);
    try {
      await operation.command.run(operation.transport);
      const sent = operation.command.body.kind;
      pending.current = null;
      if (sent === 'send') {
        if (operation.command.body.body === undefined) { setPhoto(null); if (file.current) file.current.value = ''; } else setDraft('');
        setFrom(null);
      }
      if (sent === 'delivery') setDelivery('');
      if (sent !== 'send' && sent !== 'read') setNotice('saved');
      await refresh();
    } catch (error) {
      // A definite refusal frees the form; anything else keeps the same operation so it cannot be sent twice.
      // "revision" is answered only when no receipt exists, and revisions only rise: that operation can never land.
      if (error instanceof ApiError && error.status < 500 && (!operation.command.uncertain || error.code === 'revision')) {
        pending.current = null; setNotice(refusal(error)); await refresh();
      } else setUncertain(true);
    } finally { setBusy(false); }
  };

  const submit = async (kind:Command['kind'], extra:Extra = {}) => {
    const thread = status.data?.thread;
    if (!thread || busy || pending.current) return;
    const {photo:image, ...fields} = extra;
    const command = new PendingCommand({operation_id:crypto.randomUUID(), kind, ...fields, expected_revision:thread.revision, source_revision:thread.source_revision, quote_revision:thread.quote_revision, policy_revision:thread.policy_revision});
    let upload:Blob|undefined;
    if (image) {
      setBusy(true);
      try { upload = await preparePhoto(image); } catch { setNotice('badPhoto'); return; } finally { setBusy(false); }
    }
    const path = threadPath(id);
    const transport:Transport = {
      send: body => {
        if (!upload) return authenticatedRequest<Receipt>(`${path}/commands`, {accessFingerprint:scope, method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)});
        const query = new URLSearchParams({expected_revision:String(body.expected_revision), source_revision:String(body.source_revision), policy_revision:String(body.policy_revision)});
        if (body.quote_revision !== null) query.set('quote_revision', String(body.quote_revision));
        return authenticatedRequest<Receipt>(`${path}/photos?${query}`, {accessFingerprint:scope, method:'POST', headers:{'Content-Type':'image/jpeg', 'Idempotency-Key':body.operation_id}, body:upload});
      },
      lookup: operation => authenticatedRequest<Receipt|{state:'pending'}>(`${path}/operations/${encodeURIComponent(operation)}`, {accessFingerprint:scope}),
    };
    pending.current = {command, transport};
    await attempt();
  };

  const back = <ButtonLink raised variant="outline" href={`/${locale}/messages`}>{t.back}</ButtonLink>;
  const error = status.error ?? read.error;
  const blocked = [status.error, read.error].some(cause => cause instanceof ApiError && cause.code === 'blocked');
  const denied = !blocked && [status.error, read.error].some(cause => cause instanceof ApiError && [401,403,404].includes(cause.status));
  if (denied) return <div className="messages-stack">{back}<State kind="error" title={t.denied} body={t.deniedBody}><Button raised onClick={() => void refresh()}>{t.retry}</Button></State></div>;
  if (!status.data && !error) return <Loading label={t.loading}/>;
  const thread = status.data?.thread;
  const mineBlocks = status.data?.blocked ?? [];
  if (blocked) return <div className="messages-stack">{back}
    <State title={mineBlocks.length ? t.blockedByYou : t.blockedByThem} body={t.blockedBody}>
      {mineBlocks.length > 0 && <Button raised busy={busy} onClick={() => void (pending.current ? attempt() : submit('unblock', {target:mineBlocks[0]}))}>{t.unblock}</Button>}
    </State>
    {uncertain && <Unconfirmed t={t} busy={busy} retry={() => void attempt()}/>}
  </div>;
  const other = status.data?.counterpart ?? undefined;
  const locked = busy || uncertain || !thread;
  const them = thread?.context?.counterpart || (thread?.context?.role === 'seller' ? t.theBuyer : t.theSeller);
  return <div className="messages-stack">
    {back}
    {error && <State kind="error" title={t.unavailable} body={t.recovery}><Button raised onClick={() => void refresh()}>{t.retry}</Button></State>}
    {thread && <Card><CardHead title={<bdi>{threadTitle(thread, t)}</bdi>} description={threadLine(thread, t)}
      actions={<><Button raised variant="outline" size="sm" busy={read.isFetching} onClick={() => void refresh()}>{t.refresh}</Button>
        {mineBlocks.length > 0 ? <Button raised variant="outline" size="sm" disabled={locked} onClick={() => void submit('unblock', {target:mineBlocks[0]})}>{t.unblock}</Button>
          : other && !thread.active_support && <Button raised variant="outline" size="sm" disabled={locked} onClick={() => setBlocking(true)}>{t.block}</Button>}</>}/>
      {thread.active_support && <div className="notice"><p><strong>{t.support}</strong></p><p>{t.supportBody}</p></div>}
    </Card>}
    {read.isPending && <Loading label={t.loading}/>}
    {read.data && <AnswerArrival view="messages"><Card aria-label={t.conversation} as="section">
      {(cursor > 0 || read.data.next_cursor !== null) && <div className="messages-actions">
        {cursor > 0 && <Button raised variant="outline" size="sm" onClick={() => setFrom(Math.max(0, cursor - MESSAGE_PAGE))}>{t.earlier}</Button>}
        {from !== null && <Button raised variant="outline" size="sm" onClick={() => setFrom(null)}>{t.latest}</Button>}
      </div>}
      {read.data.items.length === 0 && <State title={t.noMessages} body={t.noMessagesBody}/>}
      <ol className="messages-list">{read.data.items.map(message => <Bubble key={message.sequence} thread={id} message={message} author={message.mine ? t.you : them} t={t} locale={locale} locked={locked} ask={kind => { setReason(''); setAsking({kind, sequence:message.sequence}); }}/>)}</ol>
      {read.data.unread > 0 && <div className="messages-actions"><span className="bt-text">{t.unread.replace('{count}', formatNumber(read.data.unread, locale))}</span><Button raised variant="outline" size="sm" disabled={locked} onClick={() => void submit('read', {sequence:read.data!.items[read.data!.items.length - 1]?.sequence ?? 0})}>{t.markRead}</Button></div>}
    </Card></AnswerArrival>}
    {uncertain && <Unconfirmed t={t} busy={busy} retry={() => void attempt()}/>}
    {notice && <p role="status" className="notice">{t[notice]}</p>}
    {thread && read.data && <Card><form className="messages-stack" onSubmit={event => { event.preventDefault(); void submit('send', photo ? {photo:photo.file} : {body:draft}); }}>
      <Textarea label={t.draft} hint={t.limit} value={draft} onValueChange={setDraft} disabled={busy || uncertain}/>
      <label className="messages-file"><span className="bt-text">{t.addPhoto}</span>
        <input ref={file} className="messages-picker" type="file" accept="image/jpeg,image/png,image/webp" disabled={locked} onChange={event => { const chosen = event.currentTarget.files?.[0]; setPhoto(chosen ? {name:chosen.name, file:chosen} : null); setNotice(null); }}/>
      </label>
      {photo && <div className="messages-actions"><span className="bt-text">{t.photoChosen.replace('{name}', photo.name)}</span><Button raised variant="outline" size="sm" disabled={locked} onClick={() => { setPhoto(null); if (file.current) file.current.value = ''; }}>{t.removePhoto}</Button></div>}
      {photo && draft.trim() && <p className="bt-text">{t.photoAlone}</p>}
      <div className="messages-actions"><Button raised type="submit" busy={busy} disabled={locked || (!photo && (!draft.trim() || draft.length > 4000))}>{t.send}</Button></div>
    </form></Card>}
    {thread?.paid_held && <Card><CardHead title={t.delivery} description={t.deliveryHint}/>
      <DeliveryContacts checked={checked} scope={scope} id={id} them={them}/>
      <Textarea label={t.delivery} value={delivery} onValueChange={setDelivery} disabled={busy || uncertain}/>
      <div className="messages-actions"><Button raised disabled={locked || !delivery.trim() || delivery.length > 500} onClick={() => void submit('delivery', {body:delivery})}>{t.saveDelivery}</Button></div>
    </Card>}
    <Dialog open={asking !== null} onOpenChange={open => { if (!open) setAsking(null); }}><DialogContent title={asking?.kind === 'appeal' ? t.appealTitle : t.reportTitle} closeLabel={t.close}>
      <Textarea label={t.reason} value={reason} onValueChange={setReason}/>
      <div className="messages-actions"><Button raised disabled={locked || !reason.trim() || reason.length > 1000} onClick={() => { const asked = asking!; setAsking(null); void submit(asked.kind, {sequence:asked.sequence, body:reason}); }}>{t.submitReason}</Button><Button raised variant="outline" onClick={() => setAsking(null)}>{t.cancel}</Button></div>
    </DialogContent></Dialog>
    <Dialog open={blocking} onOpenChange={setBlocking}><DialogContent title={t.blockTitle} description={t.blockBody} closeLabel={t.close}>
      <div className="messages-actions"><Button raised disabled={locked || !other} onClick={() => { setBlocking(false); void submit('block', {target:other}); }}>{t.block}</Button><Button raised variant="outline" onClick={() => setBlocking(false)}>{t.cancel}</Button></div>
    </DialogContent></Dialog>
  </div>;
}

function Unconfirmed({t,busy,retry}:{t:Copy;busy:boolean;retry:()=>void}) {
  return <State kind="error" title={t.pending} body={t.pendingBody}><Button raised busy={busy} onClick={retry}>{t.retry}</Button></State>;
}

function Bubble({thread,message,author,t,locale,locked,ask}:{thread:string;message:Message;author:string;t:Copy;locale:'en'|'ar';locked:boolean;ask:(kind:'report'|'appeal')=>void}) {
  return <li className="messages-bubble" data-mine={message.mine}>
    <p className="bt-micro"><bdi>{author}</bdi> · <time dateTime={message.sent_at}>{formatDateTime(message.sent_at, locale)}</time></p>
    {message.body && <p className="messages-body" dir="auto">{message.body}</p>}
    {message.photo && <ProtectedPhoto thread={thread} photo={message.photo}/>}
    {message.mine && message.correction_required && <><p className="bt-text">{t.hidden}</p><Button raised variant="outline" size="sm" disabled={locked} onClick={() => ask('appeal')}>{t.appeal}</Button></>}
    {!message.mine && <Button raised variant="outline" size="sm" disabled={locked} onClick={() => ask('report')}>{t.report}</Button>}
  </li>;
}

function DeliveryContacts({scope,id,them,checked}:{scope:string;id:string;them:string;checked:number}) {
  const t = copy[useLocale()], read = usePageRead(deliveryRead(scope, id));
  const {refetch} = read, first = useRef(checked);
  useEffect(() => { if (checked !== first.current) void refetch(); }, [checked, refetch]);
  if (read.isPending) return <Loading label={t.loading}/>;
  if (read.error) return <State kind="error" title={t.unavailable} body={t.recovery}><Button raised onClick={() => void read.refetch()}>{t.retry}</Button></State>;
  if (!read.data?.items.length) return <p className="bt-text">{t.noDelivery}</p>;
  return <>{read.data.items.map(item => <p key={item.actor} className="messages-body" dir="auto"><bdi>{item.mine ? t.you : them}</bdi>: {item.value}</p>)}</>;
}
