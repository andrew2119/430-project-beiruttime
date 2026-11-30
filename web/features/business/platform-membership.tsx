"use client";
import { PageControls, pagedRequest } from "./pagination";
import { useState } from "react";
import { useBusinessRead, directoryRead } from "./reads";
import { Card, StatusBadge, Verbatim } from "@beirut-time/ui/foundation";
import { Checkbox } from "./checkbox";
import type { Membership, OfficialBusiness } from "@contracts/contracts-identity/businesses";
import { useAccessContext } from "@/shell/access-context";
import { useSession } from "@/features/identity/session";
import { useLocale } from "@/shell/locale-context";
import { businessLabel } from "@/shell/business-name";
import { accessDenied, PendingRecovery, CommandForm, useCommandSnapshot, usePendingCommands } from "./command-form";
import {
  BusinessEmpty,
  BusinessLoading,
  Feedback,
  capabilityLabel,
  Field,
  Select,
  Submit,
  text,
  useCopy,
} from "./components";
/** Whether this session sees the platform membership tool, which changes any business's access. */
export function usePlatformMembershipAccess() {
  return useSession()?.principal.permissions.includes("identity.membership.manage") ?? false;
}
export function PlatformMemberships() {
  const t = useCopy(),
    locale = useLocale(),
    access = useAccessContext(),
    [business, setBusiness] = useState("");
  const [page,setPage]=useState(1);
  const {busy, onPending: setBusy, recovery} = usePendingCommands();
  const canManage = usePlatformMembershipAccess();
  const query = useBusinessRead({
    queryKey: ["business-v2", "memberships", access.fingerprint, business,page],
    queryFn: () =>
      pagedRequest<Membership>(`/v2/businesses/${encodeURIComponent(business)}/memberships`,page),
    enabled: !!business,
    retry: false,
  });
  const data = useCommandSnapshot(
    query.isError ? undefined : query.data,
    busy, access.fingerprint, accessDenied(query.error),
  );
  // The business is picked once, from the official list, and every form below acts on it.
  const [listPage, setListPage] = useState(1);
  // Kept from the pick, so the grant still names its business after the list turns a page.
  const [chosenName, setChosenName] = useState("");
  const list = useBusinessRead({ read: directoryRead(listPage), queryKey: ["business-v2", "businesses", listPage],
    queryFn: () => pagedRequest<OfficialBusiness>("/v2/businesses", listPage, false), enabled: canManage });
  if (!canManage) return null;
  // The account reference is shown only where the name alone cannot tell two members apart. A list
  // longer than one page can hold a namesake out of sight, so every card carries it there.
  const alike = (name?: string | null) => !name || (!!data && (data.total > data.page_size || data.items.filter((item) => item.display_name === name).length > 1));
  return (
    <section aria-label={t.platformMembership}>
      <Card>
        <h2>{t.platformMembership}</h2><p>{t.grantHelp}</p>
        {list.isPending ? <BusinessLoading /> : list.isError ? <Feedback error={list.error} /> : (
          <form
            className="business-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (busy) return;
              const picked = text(new FormData(event.currentTarget), "business");
              setPage(1); setBusiness(picked);
              setChosenName(list.data?.items.find((item) => item.id === picked)?.public_name ?? "");
            }}
          >
            <Select key={listPage} name="business" label={t.chooseBusiness} defaultValue={business}
              options={list.data.items.map((item) => ({ value: item.id, label: businessLabel(item.public_name, locale) }))} />
            <Submit pending={query.isFetching || busy} label={t.openStaff} />
          </form>
        )}
        {list.data && list.data.total > list.data.page_size && <PageControls answer={list.data} change={setListPage} disabled={busy} />}
        <Feedback error={query.error} />
      </Card>
      {business && query.isPending && <BusinessLoading />}
    {busy && !data ? <PendingRecovery recovery={recovery} onPending={setBusy} refresh={() => void query.refetch()} /> : null}
      {data?.items.length === 0 && <BusinessEmpty text={t.noMembers} />}
      {data?.items.map((member) => (
        <Card key={`${member.id}:${member.revision}`}>
          <h2>
            <bdi>{member.display_name ?? t.unnamedColleague}</bdi>
          </h2>
          {alike(member.display_name) && <p>{t.accountReference}: <Verbatim>{member.subject_id}</Verbatim></p>}
          <p>
            <StatusBadge tone={member.state === "active" ? "success" : "warning"}>{t[member.state]}</StatusBadge> · {t.revision} {member.revision}
          </p>
          <p>{member.intervention_scope}</p>
          <p>
            {member.capabilities
              .map((capability) => capabilityLabel(capability, t))
              .join(" · ")}
          </p>
          {canManage && (
            <CommandForm disabled={busy} onPending={setBusy} onComplete={() => void query.refetch()}
              submit={(data, operation) => operation.membership(`/v1/memberships/${member.id}`, {
                revision: member.revision, state: text(data, "state"),
                capabilities: data.getAll("capabilities"),
                qualifications: text(data, "qualifications").split(",").map(item => item.trim()).filter(Boolean),
                intervention_scope: text(data, "scope"), reason: text(data, "reason"),
              }, "PATCH")}>
              <Select
                name="state"
                label={t.decision}
                defaultValue={member.state}
                options={(["active", "suspended", "revoked"] as const).map(
                  (state) => ({ value: state, label: t[state] }),
                )}
              />
              <Field
                name="scope"
                label={t.scopeNote}
                minLength={5}
                maxLength={300}
                defaultValue={member.intervention_scope}
              />
              <Field
                name="qualifications"
                label={t.qualifications}
                required={false}
                maxLength={1300}
                defaultValue={member.qualifications.join(", ")}
              />
              <fieldset className="business-checks">
                <legend>{t.scope}</legend>
                {[
                  "business.stock.write",
                  "business.jobs.write",
                  "business.records.read",
                  "business.staff.manage",
                ].map((capability) => (
                  <Checkbox key={capability} name="capabilities" value={capability}
                    defaultChecked={member.capabilities.includes(capability)}>
                    {capabilityLabel(capability, t)}
                  </Checkbox>
                ))}
              </fieldset>
              <Field
                name="reason"
                label={t.reason}
                minLength={5}
                maxLength={500}
              />
            </CommandForm>
          )}
        </Card>
      ))}
      {data && <PageControls answer={data} change={setPage} disabled={busy} />}
      {canManage && business && (
        <Card key={`grant:${business}`}>
          <h2>{t.grant}</h2>{chosenName && <p>{businessLabel(chosenName, locale)}</p>}
          <CommandForm disabled={busy} onPending={setBusy} onComplete={() => void query.refetch()}
            submit={(data, operation) => operation.membership("/v1/memberships", {
              business_id: business, subject_id: text(data, "subject"),
              capabilities: data.getAll("capabilities"),
              qualifications: text(data, "qualifications").split(",").map(item => item.trim()).filter(Boolean),
              intervention_scope: text(data, "scope"), reason: text(data, "reason"),
            })}>
            <Field name="subject" label={t.subjectId} maxLength={36} />
            <Field name="scope" label={t.scopeNote} minLength={5} maxLength={300} />
            <Field
              name="qualifications"
              label={t.qualifications}
              required={false}
              maxLength={1300}
            />
            <fieldset className="business-checks">
              <legend>{t.scope}</legend>
              {[
                "business.stock.write",
                "business.jobs.write",
                "business.records.read",
                "business.staff.manage",
              ].map((capability) => (
                <Checkbox key={capability} name="capabilities" value={capability}>
                  {capabilityLabel(capability, t)}
                </Checkbox>
              ))}
            </fieldset>
            <Field
              name="reason"
              label={t.reason}
              minLength={5}
              maxLength={500}
            />
          </CommandForm>
        </Card>
      )}
    </section>
  );
}
