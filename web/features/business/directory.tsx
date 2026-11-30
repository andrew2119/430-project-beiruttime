"use client";
import { useState } from "react";
import Link from "next/link";
import { PageControls, pagedRequest } from "./pagination";
import { accessDenied, PendingRecovery, CommandForm, useCommandSnapshot, usePendingCommands } from "./command-form";
import { Checkbox } from "./checkbox";
import { useBusinessRead, directoryRead } from "./reads";
import { Badge, Button, Card, StatusBadge } from "@beirut-time/ui/foundation";
import type { OfficialBusiness } from "@contracts/contracts-identity/businesses";
import type { Page } from "@contracts/contracts-identity/businesses/workspace_v2";
import {
  BusinessEmpty,
  BusinessLoading,
  Feedback,
  Field,
  Select,
  text,
  useCopy,
  Workspace,
} from "./components";
import { useAccessContext } from "@/shell/access-context";
import { useLocale } from "@/shell/locale-context";
import { BusinessName, businessNote, hasBusinessNote } from "@/shell/business-name";
import { useSession, useSessionState } from "@/features/identity/session";
import { usePublicBusinessDraft } from "./drafts";
import ShopReservations, { useShopName, useStaffShops } from "./shop-reservations";
import { shopCopy } from "./shop-reservations-copy";

/** Paging shows only when there is another page to move to. */
const morePages = (answer: Pick<Page<unknown>, "page" | "page_size" | "total">) =>
  answer.total > answer.page_size || answer.page > 1;

export default function BusinessDirectory() {
  const t = useCopy(),
    locale = useLocale(),
    access = useAccessContext();
  const { busy, onPending, recovery } = usePendingCommands();
  const [page,setPage]=useState(1),[managedPage,setManagedPage]=useState(1);
  const session = useSession(),
    sessionState = useSessionState();
  const canManage =
    session?.principal.permissions.includes("identity.businesses.manage") ??
    false;
  // Anyone who is neither an operator nor a member of a business is told how to join,
  // once the session is known, so a member never sees the question while it restores.
  const outsider = !canManage && (session ? !session.principal.organizations.length : sessionState === "signed-out");
  const {
    attachForm,
    save: saveDraft,
    clear: clearDraft,
  } = usePublicBusinessDraft(access.fingerprint);
  const query = useBusinessRead({
    read: directoryRead(page),
    queryKey: ["business-v2", "businesses",page],
    queryFn: () =>
      pagedRequest<OfficialBusiness>("/v2/businesses",page,false),
  });
  const managed = useBusinessRead({
    queryKey: ["business-v2", "business-records", access.fingerprint,managedPage],
    queryFn: () =>
      pagedRequest<OfficialBusiness>("/v2/businesses/manage/records",managedPage),
    enabled: canManage,
    retry: false,
  });
  // Someone who works in exactly one shop lands on that shop's own page; the directory follows it.
  const shops = useStaffShops();
  const own = !canManage && shops.length === 1 ? shops[0].organization_id : undefined;
  const ownName = useShopName(own), shopT = shopCopy[locale];
  const records = useCommandSnapshot(managed.isError ? undefined : managed.data, busy, access.fingerprint, accessDenied(managed.error));
  return (
    <Workspace
      title={own ? ownName ?? shopT.shopTitle : t.title}
      intro={own ? shopT.shopLead : t.intro}
      count={own && hasBusinessNote(ownName) ? <Badge tone="warning">{businessNote(locale)}</Badge> : undefined}
      quiet={!!own}
    >
      <ShopReservations />
      {own && (
        <section className="business-shop-part">
          <h2 className="bt-heading">{t.title}</h2>
          <p className="bt-text">{t.intro}</p>
        </section>
      )}
      {query.isPending ? (
        <BusinessLoading />
      ) : query.isError ? (
        <>
          <Feedback error={query.error} />
          <Button onClick={() => query.refetch()}>{t.retry}</Button>
        </>
      ) : !query.data.items.length ? (
        <BusinessEmpty text={t.empty} />
      ) : (
        <div className="business-grid">
          {query.data.items.map((business) => (
            <Card key={business.id} className="business-card">
              <p className="business-eyebrow">
                {business.kind === "brand" ? t.brand : t.dealer}
              </p>
              <BusinessName name={business.public_name} />
              <ul>
                {business.capabilities.map((capability) => (
                  <li key={capability}>{t[capability]}</li>
                ))}
              </ul>
            </Card>
          ))}
        </div>
      )}
      {query.data && !query.isError && morePages(query.data) && <PageControls answer={query.data} change={setPage} />}
      {outsider && (
        <p>
          {t.joinAsk}{" "}
          <Link className="text-primary-ink underline underline-offset-2" href={`/${locale}/help#help-support`}>
            {t.joinContact}
          </Link>
        </p>
      )}
    {busy && !records ? <PendingRecovery recovery={recovery} onPending={onPending} refresh={() => void managed.refetch()} /> : null}
      {records?.items.map((business) => (
        <Card key={`${business.id}:${business.revision}`}>
          <BusinessName name={business.public_name} />
          {business.sample && !hasBusinessNote(business.public_name) && <StatusBadge tone="neutral">{t.sample}</StatusBadge>}
          <p>
            {t[business.state]} · {t.revision} {business.revision}
          </p>
          <small>
            {t.recordRef}: <bdi dir="ltr">{business.id}</bdi>
          </small>
          <CommandForm disabled={busy} onPending={onPending}
            onComplete={() => { void query.refetch(); void managed.refetch(); }}
            submit={(data, operation) => operation.membership(`/v1/businesses/${business.id}`, {
              revision: business.revision,
              state: business.state === "active" ? "revoked" : "active",
              reason: text(data, "reason"),
            }, "PATCH")}
          >
            <Field
              name="reason"
              label={t.reason}
              minLength={5}
              maxLength={500}
            />
          </CommandForm>
        </Card>
      ))}
      <Feedback error={managed.error} />
      {records && morePages(records) && <PageControls answer={records} change={setManagedPage} disabled={busy} />}
      {canManage && (
        <Card>
          <h2>{t.onboard}</h2>
          <CommandForm disabled={busy} onPending={onPending}
            formRef={attachForm}
            onChange={saveDraft}
            onComplete={() => {
              clearDraft();
              void query.refetch();
              void managed.refetch();
            }}
            submit={(data, operation) => operation.membership("/v1/businesses", {
              legal_name: text(data, "legal_name"),
              public_name: text(data, "public_name"),
              kind: text(data, "kind"),
              capabilities: data.getAll("capabilities"),
              assurance_reference: text(data, "assurance"),
              reason: text(data, "reason"),
              sample: data.get("sample") === "on",
              confirmation_ref: text(data, "confirmation_ref") || null,
              confirmed_scope: data.getAll("confirmed_scope"),
            })}
          >
            <Field name="legal_name" label={t.legalName} minLength={2} />
            <Field
              name="public_name"
              label={t.publicName}
              minLength={2}
              maxLength={120}
            />
            <Select
              name="kind"
              label={t.kind}
              options={[
                { value: "dealer", label: t.dealer },
                { value: "brand", label: t.brand },
              ]}
            />
            <Field
              name="assurance"
              label={t.assurance}
              minLength={5}
              maxLength={160}
            />
            <fieldset className="business-checks">
              <legend>{t.scope}</legend>
              {(["sales", "customization", "servicing"] as const).map(
                (capability) => (
                  <Checkbox key={capability}
                      name="capabilities"
                      value={capability}
                      defaultChecked={capability === "sales"}
                    >{t[capability]}</Checkbox>
                ),
              )}
            </fieldset>
            <Field name="confirmation_ref" label={t.confirmationReference} required={false} maxLength={36} />
            <fieldset className="business-checks">
              <legend>{t.confirmedScope}</legend>
              <p>{t.confirmationHelp}</p>
              {(["sales", "customization", "servicing"] as const).map(capability => (
                <Checkbox key={capability} name="confirmed_scope" value={capability}>
                  {t[capability]}
                </Checkbox>
              ))}
            </fieldset>
            <Field
              name="reason"
              label={t.reason}
              minLength={5}
              maxLength={500}
            />
            <Checkbox name="sample" className="business-check">{t.sampleInput}</Checkbox>
          </CommandForm>
        </Card>
      )}
    </Workspace>
  );
}
