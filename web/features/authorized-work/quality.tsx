'use client';
import { labSignal } from '@/features/lab/signal';
import { useState } from 'react';
import { Button, Card, Input, Textarea, State, Skeleton, Segmented, formatNumber, formatDateTime } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { ApiError } from '@/lib/api/client';
import type { QualityCheck, QualityStanding } from '@contracts/contracts-service/authorized-work/v1';
import { sendCheck } from './read';
import { copyFor, isAccessDenied, refusal } from './words';

const AREAS = ['condition', 'fit', 'returned_parts'] as const;
type Verdict = '' | 'passed' | 'failed';
type Test = { name: string; result: string; verdict: Verdict };
type Finding = { note: string; verdict: Verdict };
const test: Test = { name: '', result: '', verdict: '' };
const blank = { tests: [test], condition: { note: '', verdict: '' } as Finding, fit: { note: '', verdict: '' } as Finding,
  returned_parts: { note: '', verdict: '' } as Finding };
type Read = { data?: QualityStanding; error: unknown; isError: boolean; isPending: boolean; refetch: () => unknown };

/** A second staff member's check of finished work. The service decides who may record one and what it changes. */
export default function Quality({ fingerprint, organization, job, standing, disabled, onRecorded }: {
  fingerprint: string; organization: string; job: string; standing: Read; disabled: boolean; onRecorded: () => void }) {
  const locale = useLocale(); const t = copyFor(locale);
  const word = (key: string) => String(t[key as keyof typeof t] ?? t.unavailable);
  const [entry, setEntry] = useState(blank);
  // The job as it stood when this check was started: more recorded since is looked at before the check is sent.
  const [started, setStarted] = useState<number | null>(null);
  // An unconfirmed check is kept as it was sent, so sending it again can never record it twice.
  const [attempt, setAttempt] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const data = standing.data;
  const complete = entry.tests.every(row => row.name.trim() && row.result.trim() && row.verdict)
    && AREAS.every(area => entry[area].note.trim() && entry[area].verdict);
  const write = (next: typeof blank) => {
    if (data) setStarted(current => current ?? data.revision);
    setEntry(next);
  };
  const setTest = (index: number, change: Partial<Test>) =>
    write({ ...entry, tests: entry.tests.map((row, at) => at === index ? { ...row, ...change } : row) });
  const moved = !attempt && started !== null && data !== undefined && data.revision !== started;
  const verdicts = [{ value: 'passed', label: t.checkPassed }, { value: 'failed', label: t.checkFailed }];
  // After more work is recorded no earlier outcome is carried over; what was typed stays.
  const lookedAgain = (revision: number) => {
    const cleared = <T extends { verdict: Verdict },>(row: T): T => ({ ...row, verdict: '' });
    setEntry({ tests: entry.tests.map(cleared), condition: cleared(entry.condition), fit: cleared(entry.fit),
      returned_parts: cleared(entry.returned_parts) });
    setStarted(revision);
  };
  const submit = async () => {
    if (!data || busy || disabled || moved) return;
    const finding = (area: typeof AREAS[number]) => ({ note: entry[area].note, passed: entry[area].verdict === 'passed' });
    const body = attempt || JSON.stringify({ schema_version: 'authorized-work.v1', operation_id: crypto.randomUUID(),
      expected_revision: started ?? data.revision,
      tests: entry.tests.map(row => ({ name: row.name, result: row.result, passed: row.verdict === 'passed' })),
      condition: finding('condition'), fit: finding('fit'), returned_parts: finding('returned_parts') } satisfies QualityCheck);
    setAttempt(body); setBusy(true); setProblem('');
    try {
      await sendCheck(fingerprint, organization, job, body);
      labSignal('job-step-saved');
      setAttempt(''); setEntry(blank); setStarted(null);
    } catch (error) {
      // A refusal ends this check with nothing recorded; a lost or failed answer keeps it for another try.
      if (error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) {
        setAttempt('');
        setProblem(['own_work', 'work_not_complete', 'already_passed'].includes(error.code) ? `quality_${error.code}` : refusal(error) ?? 'checkRefused');
      } else setProblem('checkUnconfirmed');
    } finally {
      setBusy(false);
      onRecorded();
    }
  };
  // A kept check stays on show until it is answered, whatever the job now says: sending it again is how it is settled.
  const open = data && (Boolean(attempt) || data.blocked === null);
  // A refusal wins over anything already loaded or typed.
  if (isAccessDenied(standing.error)) return <section aria-label={t.qualityTitle} className="bt-work-quality">
    <h2 className="bt-heading">{t.qualityTitle}</h2>
    <State title={t.qualityTitle} headingLevel={3} kind="error" body={word(refusal(standing.error) ?? 'denied')}>
      <Button raised onClick={() => void standing.refetch()}>{t.retry}</Button></State>
  </section>;
  return <section aria-label={t.qualityTitle} className="bt-work-quality">
    <h2 className="bt-heading">{t.qualityTitle}</h2>
    <p className="bt-text">{t.qualityAbout}</p>
    {standing.isPending && !data && <Skeleton/>}
    {standing.isError && <State title={t.qualityTitle} headingLevel={3} kind="error" body={word(refusal(standing.error) ?? 'unavailable')}>
      <Button raised onClick={() => void standing.refetch()}>{t.retry}</Button></State>}
    {data && <>
      <p className="bt-text" role="status"><strong>{word(`quality_${data.status}`)}</strong></p>
      {data.blocked && ['read_only', 'own_work', 'unpaid'].includes(data.blocked) && ['awaiting_check', 'reopened'].includes(data.status)
        && <p className="bt-text">{word(`quality_${data.blocked}`)}</p>}
      {data.return_parts.length > 0 && <>
        <h3 className="bt-heading">{t.qualityParts}</h3>
        <ul className="bt-work-steps">{data.return_parts.map((part, index) => <li key={index} className="bt-text">
          <bdi>{part.reference}</bdi> · {t.quantity}: {formatNumber(part.quantity, locale)} · {word(part.disposition)}</li>)}</ul>
      </>}
      {open && <>
        <fieldset disabled={busy || disabled || Boolean(attempt)}>
          {entry.tests.map((row, index) => {
            const title = `${t.qualityTest} ${formatNumber(index + 1, locale)}`;
            return <fieldset key={index}>
              <legend className="bt-heading">{title}</legend>
              <Input id={`quality-test-${index}`} label={t.qualityTestName} value={row.name} onValueChange={name => setTest(index, { name: name.slice(0, 160) })}/>
              <Input id={`quality-result-${index}`} label={t.qualityTestResult} value={row.result} onValueChange={result => setTest(index, { result: result.slice(0, 160) })}/>
              <Segmented label={`${title}: ${t.qualityVerdict}`} locale={locale} value={row.verdict || null} options={verdicts} disabled={busy || disabled || Boolean(attempt)}
                onValueChange={verdict => setTest(index, { verdict: verdict as Verdict })}/>
              {entry.tests.length > 1 && <Button raised variant="outline" aria-label={`${t.qualityRemove}: ${title}`}
                onClick={() => write({ ...entry, tests: entry.tests.filter((_, at) => at !== index) })}>{t.qualityRemove}</Button>}
            </fieldset>;
          })}
          {entry.tests.length < 20 && <Button raised variant="outline" onClick={() => write({ ...entry, tests: [...entry.tests, test] })}>{t.qualityAdd}</Button>}
          {AREAS.map(area => <fieldset key={area}>
            <legend className="bt-heading">{word(`area_${area}`)}</legend>
            <Textarea id={`quality-${area}`} label={word(`note_${area}`)} value={entry[area].note}
              onValueChange={note => write({ ...entry, [area]: { ...entry[area], note: note.slice(0, 2000) } })}/>
            <Segmented label={`${word(`area_${area}`)}: ${t.qualityVerdict}`} locale={locale} value={entry[area].verdict || null} options={verdicts} disabled={busy || disabled || Boolean(attempt)}
              onValueChange={verdict => write({ ...entry, [area]: { ...entry[area], verdict: verdict as Verdict } })}/>
          </fieldset>)}
        </fieldset>
        <p className="bt-text">{t.qualityEffect}</p>
        {moved && <State title={t.qualityMoved} headingLevel={3} kind="error" body={t.qualityMovedBody}>
          <Button raised variant="outline" onClick={() => lookedAgain(data.revision)}>{t.qualityReviewed}</Button></State>}
        <Button raised disabled={busy || disabled || (!attempt && (!complete || moved))} onClick={() => void submit()}>{attempt && !busy ? t.retry : t.qualitySave}</Button>
      </>}
    </>}
    {problem && <State title={t.notSaved} headingLevel={3} kind="error" body={word(problem)}/>}
    {data && data.checks.length > 0 && <>
      <h3 className="bt-heading">{t.qualityRecorded}</h3>
      {data.checks.map(check => <Card key={check.checked_at}>
        <p className="bt-text"><strong>{check.passed ? t.checkPassed : t.checkFailed}</strong> · {check.by_you ? t.checkedByYou : t.checkedByOther} · <time dateTime={check.checked_at}>{formatDateTime(check.checked_at, locale)}</time></p>
        <ul className="bt-work-steps">
          {check.tests.map((row, index) => <li key={index} className="bt-text"><bdi>{row.name}</bdi>: <bdi>{row.result}</bdi> · {row.passed ? t.checkPassed : t.checkFailed}</li>)}
          {AREAS.map(area => <li key={area} className="bt-text">{word(`area_${area}`)}: <bdi>{check[area].note}</bdi> · {check[area].passed ? t.checkPassed : t.checkFailed}</li>)}
        </ul>
      </Card>)}
    </>}
  </section>;
}
