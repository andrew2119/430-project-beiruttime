'use client';
import { useState } from 'react';
import { Button, ButtonLink, Checkbox, Input, Radio, State, Textarea, formatNumber } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { ApiError } from '@/lib/api/client';
import { sendDiagnosis, type Diagnosis, type DiagnosisLine } from './read';
import { copyFor, comma } from './words';

const MAX_LINES = 40;
const blank: DiagnosisLine = { label: '', kind: 'labor', mandatory: true };
const PROBLEMS: Record<string, 'diagnosisHeld' | 'diagnosisChanged' | 'diagnosisRequiredLine'> = {
  diagnosis_held: 'diagnosisHeld', source_changed: 'diagnosisChanged', required_line: 'diagnosisRequiredLine',
};

/** Where the price page starts from: this request and the diagnosis it is priced against. */
export const priceHref = (locale: string, organization: string, saved: Diagnosis) => `/${locale}/repair-quotes?${new URLSearchParams({
  source_id: saved.case_id, source_revision: String(saved.case_revision), assessment_id: saved.assessment_id,
  assessment_revision: String(saved.revision), organization_id: organization,
})}`;

/** The shop writes what it found and the work it proposes, then sends its price for that work. */
export default function RequestDiagnosis({ fingerprint, organization, request, revision, saved, onSaved }:
  { fingerprint: string; organization: string; request: string; revision: number; saved?: Diagnosis; onSaved: () => void }) {
  const locale = useLocale(); const t = copyFor(locale);
  const [draft, setDraft] = useState<{ base: number; asked: number; diagnosis: string; lines: DiagnosisLine[] } | null>(null);
  const [busy, setBusy] = useState(false); const [problem, setProblem] = useState('');
  const write = () => {
    setProblem('');
    setDraft(saved ? { base: saved.revision, asked: revision, diagnosis: saved.diagnosis, lines: saved.lines.map(({ label, kind, mandatory }) => ({ label, kind, mandatory })) }
      : { base: 0, asked: revision, diagnosis: '', lines: [blank] });
  };
  if (!draft) return <div className="bt-work-arrival">
    <p className="bt-text"><strong>{!saved ? t.requestNext : saved.current ? t.diagnosisSaved : t.diagnosisOutdated}</strong></p>
    {saved && <>
      <p className="bt-text"><bdi>{saved.diagnosis}</bdi></p>
      <ul className="bt-work-lines">{saved.lines.map(line => <li key={line.id} className="bt-text"><bdi>{line.label}</bdi>{comma(locale)}{line.kind === 'part' ? t.linePart : t.lineLabor}{comma(locale)}{line.mandatory ? t.lineRequired : t.lineOptional}</li>)}</ul>
    </>}
    <div className="bt-work-pages">
      {saved?.current && <ButtonLink raised href={priceHref(locale, organization, saved)}>{t.sendPrice}</ButtonLink>}
      <Button raised variant={saved?.current ? 'outline' : 'default'} onClick={write}>{saved ? t.changeDiagnosis : t.writeDiagnosis}</Button>
    </div>
  </div>;
  const change = (index: number, line: Partial<DiagnosisLine>) =>
    setDraft({ ...draft, lines: draft.lines.map((row, at) => at === index ? { ...row, ...line } : row) });
  const complete = draft.diagnosis.trim() !== '' && draft.lines.every(line => line.label.trim() !== '') && draft.lines.some(line => line.mandatory);
  // Someone else saved since this entry was started: it is shown before anything can replace it.
  const moved = saved !== undefined && saved.revision !== draft.base;
  // So is a request the customer has changed: the writer says the entry still answers it.
  const asked = draft.asked !== revision;
  const save = async () => {
    setBusy(true); setProblem('');
    try {
      await sendDiagnosis(fingerprint, organization, request, JSON.stringify({
        expected_revision: draft.base, case_revision: draft.asked, diagnosis: draft.diagnosis.trim(),
        lines: draft.lines.map(line => ({ ...line, label: line.label.trim() })),
      }));
      setDraft(null); onSaved();
    } catch (error) {
      const known = error instanceof ApiError ? PROBLEMS[error.code] : undefined;
      setProblem(known ?? (error instanceof ApiError && (error.status === 401 || error.status === 403) ? 'denied' : 'diagnosisFailed'));
      if (known === 'diagnosisChanged') onSaved();
    } finally { setBusy(false); }
  };
  return <fieldset className="bt-work-arrival" disabled={busy}>
    <legend className="bt-text">{t.writeDiagnosis}</legend>
    <Textarea id={`diagnosis-${request}`} label={t.diagnosisText} value={draft.diagnosis} onValueChange={value => setDraft({ ...draft, diagnosis: value.slice(0, 2000) })}/>
    {draft.lines.map((line, index) => <fieldset key={index} className="bt-work-arrival">
      <legend className="bt-text">{t.workItem} {formatNumber(index + 1, locale)}</legend>
      <Input id={`line-${request}-${index}`} label={t.lineLabel} value={line.label} onValueChange={value => change(index, { label: value.slice(0, 160) })}/>
      <div className="bt-work-pages">
        <Radio name={`kind-${request}-${index}`} label={t.lineLabor} checked={line.kind === 'labor'} onCheckedChange={() => change(index, { kind: 'labor' })}/>
        <Radio name={`kind-${request}-${index}`} label={t.linePart} checked={line.kind === 'part'} onCheckedChange={() => change(index, { kind: 'part' })}/>
      </div>
      <Checkbox label={t.lineRequiredAsk} checked={line.mandatory} onCheckedChange={mandatory => change(index, { mandatory })}/>
      {draft.lines.length > 1 && <Button raised variant="outline" onClick={() => setDraft({ ...draft, lines: draft.lines.filter((_, at) => at !== index) })}>{t.removeLine}</Button>}
    </fieldset>)}
    {draft.lines.length < MAX_LINES && <Button raised variant="outline" onClick={() => setDraft({ ...draft, lines: [...draft.lines, blank] })}>{t.addLine}</Button>}
    {problem && !moved && !asked && <State kind="error" title={String(t[problem as keyof typeof t])} body={t.diagnosisKept} headingLevel={3}/>}
    {moved && <State kind="error" title={t.diagnosisNewer} body={saved.diagnosis} headingLevel={3}>
      <Button raised variant="outline" onClick={write}>{t.diagnosisUseNewer}</Button>
    </State>}
    {asked && <State kind="error" title={t.diagnosisRequestMoved} body={t.diagnosisKept} headingLevel={3}>
      <Button raised variant="outline" onClick={() => { setProblem(''); setDraft({ ...draft, asked: revision }); }}>{t.diagnosisKeepWriting}</Button>
    </State>}
    <div className="bt-work-pages">
      <Button raised disabled={busy || !complete || moved || asked} onClick={() => void save()}>{t.saveDiagnosis}</Button>
      <Button raised variant="outline" onClick={() => setDraft(null)}>{t.cancel}</Button>
    </div>
  </fieldset>;
}
