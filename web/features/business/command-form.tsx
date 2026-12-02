'use client';
import { useEffect, useRef, useState, type ReactNode, type Ref, type FormEventHandler } from 'react';
import { Button, State, formatDateTime, Verbatim } from '@beirut-time/ui/foundation';
import type { BusinessResult } from '@contracts/contracts-identity/businesses/workspace_v2';
import { ApiError } from '@/lib/api/client';
import { useLocale } from '@/shell/locale-context';
import { BusinessOperation } from './operation-v2';
import { Feedback, useAction, useCopy } from './components';

export function knownRejection(error:unknown) {
  return error instanceof ApiError && [400,403,409,413,415,422].includes(error.status);
}

export function accessDenied(error: unknown) {
  return error instanceof ApiError && [401, 403].includes(error.status);
}

export type PendingChange = (pending: boolean, operationId: string, operation?: BusinessOperation) => void;

export function usePendingCommands(ownsOperations = true) {
  const [operations, setOperations] = useState<ReadonlySet<string>>(new Set());
  const [recovery] = useState(new Map<string, BusinessOperation>());
  useEffect(() => () => {
    if (ownsOperations) { recovery.forEach(operation => operation.dispose()); recovery.clear(); }
  }, [recovery, ownsOperations]);
  const onPending: PendingChange = (pending, operationId, operation) => setOperations(previous => {
    if (pending && operation) recovery.set(operationId, operation);
    if (!pending) recovery.delete(operationId);
    const next = new Set(previous);
    if (pending) next.add(operationId); else next.delete(operationId);
    return next;
  });
  return { busy: operations.size > 0, onPending, recovery };
}

/** Keep the mounted command's source facts until its immutable request resolves.
 * Temporary failures and newer revisions cannot replace an unresolved form.
 * Denial and access changes clear private facts immediately. */
export function useCommandSnapshot<T>(value: T, pending: boolean, scope: string | null, denied = false) {
  const permittedValue = denied ? undefined : value;
  const [snapshot, setSnapshot] = useState({ scope, value: permittedValue });
  if (snapshot.scope !== scope || (denied && snapshot.value !== undefined) || (!pending && snapshot.value !== permittedValue)) {
    setSnapshot({ scope, value: permittedValue });
  }
  return denied ? undefined : pending && snapshot.scope === scope ? snapshot.value : value;
}

/** A server time, read in Beirut; an unreadable value is shown as sent. */
function BeirutTime({ value }: { value: string }) {
  const locale = useLocale();
  return <time dateTime={value}>{formatDateTime(value, locale, value)}</time>;
}

/** One command. An answer the server gives to the first attempt is final: a refusal
 * shows its reason and hands the fields back for editing. Only an attempt whose outcome
 * is unknown (the connection failed) stays pending, with recover and retry. */
export function CommandForm({ children, submit, onComplete, onPending, disabled=false, formRef, onChange, hideReference=false }: {
  children: ReactNode;
  /** Desks where nobody reads references keep the retry identity without printing it or raw follow-up words. */
  hideReference?: boolean;
  formRef?: Ref<HTMLFormElement>;
  onChange?: FormEventHandler<HTMLFormElement>;
  submit: (data: FormData, operation: BusinessOperation) => Promise<BusinessResult>;
  onComplete: () => void;
  onPending?: PendingChange;
  disabled?: boolean;
}) {
  const t = useCopy(), action = useAction();
  const retry = useRef<(() => Promise<BusinessResult>) | null>(null);
  const operation = useRef<BusinessOperation | null>(null);
  const resolved = useRef(false);
  // Set once an attempt's outcome is unknown; a later refusal may then answer a copy of
  // an attempt that already went through, so the command stays pending.
  const uncertain = useRef(false);
  const [started, setStarted] = useState(false);
  const [rejected, setRejected] = useState(false);
  const [result, setResult] = useState<BusinessResult | null>(null);
  useEffect(() => () => { if (resolved.current) operation.current?.dispose(); }, []);
  const blocked = action.pending || (disabled && result?.operation_state === 'committed');
  const isBlocked = () => action.pending || (disabled && resolved.current);
  const release = () => {
    if (operation.current) onPending?.(false, operation.current.id);
    operation.current?.dispose(); operation.current = null; retry.current = null; uncertain.current = false;
    setStarted(false); setResult(null);
  };
  const run = (invoke: () => Promise<BusinessResult>) => {
    if (isBlocked()) return;
    void action.run(async () => {
    resolved.current = false;
    setRejected(false);
    setResult(null);
    onPending?.(true, operation.current!.id, operation.current!);
    try {
      const response = await invoke();
      setResult(response);
      if (response.operation_state === 'committed') {resolved.current = true; onPending?.(false, operation.current!.id); onComplete();}
      else uncertain.current = true;
    } catch (error) {
      if (knownRejection(error) && (!uncertain.current || !accessDenied(error))) {resolved.current = true; setRejected(true); release();}
      else uncertain.current = true;
      throw error;
    }
  }, false);
  };
  const committed = result?.operation_state === 'committed';
  return <div>
    <form ref={formRef} onChange={onChange} className="business-form" onSubmit={event => {
      event.preventDefault();
      if (started || action.pending || disabled) return;
      const data = new FormData(event.currentTarget);
      operation.current ??= new BusinessOperation();
      const current = operation.current;
      setStarted(true);
      onPending?.(true, operation.current!.id, operation.current!);
      retry.current = () => submit(data, current);
      current.retainSubmission(retry.current);
      run(retry.current);
    }}>
      <fieldset disabled={started || action.pending || disabled} className="business-command-fields">{children}</fieldset>
      <Button raised type="submit" disabled={started || disabled} busy={action.pending}>{rejected ? t.editRetry : t.save}</Button>
    </form>
    {started && <>
      <State kind={committed ? "empty" : "loading"} title={committed ? t[result.state] : t.pending} body={committed ? t.savedHelp : t.operationHelp} />
      {!hideReference && result?.next_actor && <p>{t.responsible}: <bdi>{result.next_actor}</bdi></p>}
      {!hideReference && result?.next_review_at && <p>{t.followUp}: <BeirutTime value={result.next_review_at} /></p>}
      {!committed && <>
        <Button raised disabled={blocked} onClick={() => run(() => operation.current!.recover())}>{t.recoverAction}</Button>
        <Button raised disabled={blocked} onClick={() => run(() => retry.current!())}>{t.retry}</Button>
      </>}
      {committed && <Button raised disabled={blocked} onClick={() => {
        if (isBlocked() || !resolved.current) return;
        release(); onComplete();
      }}>{t.newAction}</Button>}
    </>}
    <Feedback error={action.error} />
  </div>;
}

/** Recovery contains action references only; denied records stay unmounted. */
export function PendingRecovery({ recovery, onPending, refresh, hideReference=false }: {
  hideReference?: boolean;
  recovery: ReadonlyMap<string, BusinessOperation>; onPending: PendingChange; refresh: () => void;
}) {
  const t = useCopy(), action = useAction();
  return <>{Array.from(recovery, ([id, operation]) => <div key={id}>
    {!hideReference && <p>{t.actionReference}: <Verbatim>{id}</Verbatim></p>}
    <Button raised disabled={action.pending} onClick={() => void action.run(async () => {
      const result = await operation.recover();
      if (result.operation_state === 'committed') { onPending(false, id); operation.dispose(); refresh(); }
    }, false)}>{t.recoverAction}</Button>
    <Button raised disabled={action.pending} onClick={() => void action.run(async () => {
      try {
        const result = await operation.replay();
        if (result.operation_state === 'committed') { onPending(false, id); operation.dispose(); refresh(); }
      } catch (error) {
        if (knownRejection(error) && !accessDenied(error)) { onPending(false, id); operation.dispose(); refresh(); }
        throw error;
      }
    }, false)}>{t.retry}</Button>
  </div>)}<Feedback error={action.error} /></>;
}
