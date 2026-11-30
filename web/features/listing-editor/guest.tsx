"use client";
import type { ReactNode } from "react";
import { ButtonLink, State } from "@beirut-time/ui/foundation";
import { signInHref, useSession, useSessionState } from "@/features/identity/session";
import { PageHeader, PageLayout } from "@/shell/page-header";
import { useLocale } from "@/shell/locale-context";
import { scopedHref } from "./api";
import { copy } from "./copy";
import { ListingSkeleton } from "./row-skeleton";

/** A signed-out visitor to one listing is only asked to sign in, and comes back to the same listing afterwards. */
export function SellerGate({ next, organization, children }: { next: string; organization: string | null; children: ReactNode }) {
  const locale = useLocale(),
    t = copy(locale),
    session = useSession(),
    state = useSessionState();
  if (session || (state !== "signed-out" && state !== "restoring")) return children;
  return (
    <PageLayout className="le-page">
      <PageHeader title={t.title} count={t.intro} />
      {state === "restoring" ? <ListingSkeleton label={t.loading} /> : (
        <State title={t.signIn} body={t.editorSignIn}>
          <ButtonLink raised href={signInHref(scopedHref(next, organization), locale)}>{t.signIn}</ButtonLink>
        </State>
      )}
    </PageLayout>
  );
}
