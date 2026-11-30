'use client';
import { useState } from 'react';
import { Button, Input, Textarea, State } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { ApiError } from '@/lib/api/client';
import { sendArrival } from './read';
import { copyFor, refusal } from './words';

const blank = { watch: '', items: '', location: '', condition: '' };

/** The shop records that a job's watch arrived. Orders keeps one arrival per job, so sending again is safe. */
export default function Arrival({ fingerprint, organization, job, label, onRecorded }:
  { fingerprint: string; organization: string; job: string; label: string; onRecorded: () => void }) {
  const locale = useLocale(); const t = copyFor(locale);
  const [open, setOpen] = useState(false); const [fields, setFields] = useState(blank);
  const [busy, setBusy] = useState(false); const [problem, setProblem] = useState('');
  const field = (key: keyof typeof blank, length: number) => (value: string) => setFields({ ...fields, [key]: value.slice(0, length) });
  const save = async () => {
    setBusy(true); setProblem('');
    try {
      await sendArrival(fingerprint, organization, job, JSON.stringify({
        actual_watch: fields.watch.trim(),
        accessories: fields.items.split('\n').map(item => item.trim().slice(0, 200)).filter(Boolean).slice(0, 20),
        location: fields.location.trim(), condition: fields.condition.trim(),
      }));
      setOpen(false); onRecorded();
    } catch (error) {
      setProblem(refusal(error) ?? (error instanceof ApiError && error.status === 422 ? 'correction' : 'unavailable'));
    } finally { setBusy(false); }
  };
  if (!open) return <Button raised aria-label={`${t.receive}: ${label}`} onClick={() => setOpen(true)}>{t.receive}</Button>;
  return <fieldset className="bt-work-arrival" disabled={busy}>
    <legend className="bt-text">{t.receive}</legend>
    <Input id={`arrival-watch-${job}`} label={t.actualWatch} value={fields.watch} onValueChange={field('watch', 300)}/>
    <Textarea id={`arrival-items-${job}`} label={t.accessories} value={fields.items} onValueChange={field('items', 2000)}/>
    <Input id={`arrival-location-${job}`} label={t.location} value={fields.location} onValueChange={field('location', 200)}/>
    <Textarea id={`arrival-condition-${job}`} label={t.condition} value={fields.condition} onValueChange={field('condition', 2000)}/>
    {problem && <State kind="error" title={String(t[problem as keyof typeof t])} body={t.arrivalKept}/>}
    <div className="bt-work-pages">
      <Button raised disabled={busy || !fields.watch.trim() || !fields.location.trim() || !fields.condition.trim()} onClick={() => void save()}>{t.saveArrival}</Button>
      <Button raised variant="outline" onClick={() => setOpen(false)}>{t.cancel}</Button>
    </div>
  </fieldset>;
}
