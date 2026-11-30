'use client';
import { useState } from 'react';
import { Button, Card, Input, MiddleTruncate, State } from '@beirut-time/ui/foundation';
import type { PersonMatch, PersonMatches, StaffWorkspace } from '@contracts/contracts-identity/businesses/workspace_v2';
import { businessRequest } from './transport';
import { Feedback, Submit, text, useCopy } from './components';

/** A person an owner found by the whole email address they verified, with the address entered. */
export type FoundPerson = PersonMatch & { email: string };

export function findPerson(business: string, email: string) {
  return businessRequest<PersonMatches>(`/v2/business-staff/workspaces/${encodeURIComponent(business)}/people`, {
    method: 'POST', body: JSON.stringify({ email }),
  });
}

/** Finds people by a verified email, then asks the owner to confirm the name before any access is given. */
export function ColleagueFinder({ data, busy = false, onConfirm }: {
  data: StaffWorkspace; busy?: boolean; onConfirm: (person: FoundPerson) => void;
}) {
  const t = useCopy();
  const [found, setFound] = useState<FoundPerson[] | null>(null);
  const [error, setError] = useState<unknown>(null), [searching, setSearching] = useState(false);
  if (found?.length) return <PersonConfirmation people={found} data={data} busy={busy} onConfirm={onConfirm} onSearchAgain={() => setFound(null)} />;
  return <Card>
    <h2>{t.addColleague}</h2>
    <form className="business-form" onSubmit={event => {
      event.preventDefault(); if (busy || searching) return;
      const email = text(new FormData(event.currentTarget), 'email');
      setSearching(true); setError(null); setFound(null);
      findPerson(data.organization_id, email).then(result => setFound(result.items.map(person => ({ ...person, email }))), setError)
        .finally(() => setSearching(false));
    }}>
      <Input name="email" type="email" label={t.colleagueEmail} hint={t.addColleagueHelp} autoComplete="off" required />
      <Submit pending={busy || searching} label={t.findColleague} />
    </form>
    {found?.length === 0 && <NoPersonFound />}
    <Feedback error={error} />
  </Card>;
}

/** The one plain answer for every address that no active account verified. */
export function NoPersonFound() {
  const t = useCopy();
  return <div role="status"><State title={t.noAccountFound} body="" /></div>;
}

/** The true answer for a found person who already has a membership of this business, or null for a new person. */
function known(person: FoundPerson, data: StaffWorkspace, t: ReturnType<typeof useCopy>) {
  if (person.id === data.actor_id) return t.colleagueIsYou;
  // The lookup reads the person's membership itself, so the answer never depends on the list page on screen.
  const member = person.membership;
  if (!member) return null;
  if (!member.ordinary) return member.state === 'revoked' ? t.ownerRemoved : member.state === 'suspended' ? t.ownerSuspended : t.colleagueIsOwner;
  return member.state === 'revoked' ? t.colleagueRemoved : member.state === 'suspended' ? t.colleagueSuspended : t.alreadyColleague;
}

export function PersonConfirmation({ people, data, busy = false, onConfirm, onSearchAgain }: {
  people: FoundPerson[]; data: StaffWorkspace; busy?: boolean;
  onConfirm: (person: FoundPerson) => void; onSearchAgain: () => void;
}) {
  const t = useCopy();
  return <Card>
    <h2>{t.addColleague}</h2>
    <p>{people.length > 1 ? t.chooseColleague : t.confirmColleague}</p>
    {people.map(person => {
      const answer = known(person, data, t);
      return <div key={person.id}>
        <p><strong><bdi>{person.display_name}</bdi></strong> · <MiddleTruncate text={person.email} kind="email"/></p>
        {answer ? <State title={answer} body="" />
          : <ActionForm busy={busy} label={t.confirmColleagueAction} onAction={() => onConfirm(person)} />}
      </div>;
    })}
    <ActionForm busy={busy} label={t.searchAgain} onAction={onSearchAgain} quiet />
  </Card>;
}

/** One action as a form that submits through the feature's one submit control. */
export function ActionForm({ busy, label, onAction, quiet = false }: { busy: boolean; label: string; onAction: () => void; quiet?: boolean }) {
  return <form className="business-form" onSubmit={event => { event.preventDefault(); if (!busy) onAction(); }}>
    <Button type="submit" disabled={busy} raised variant={quiet ? 'outline' : 'default'}>{label}</Button>
  </form>;
}
