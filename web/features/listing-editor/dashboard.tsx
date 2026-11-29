"use client";
import { lazy, Suspense, useMemo } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { ButtonLink } from "@beirut-time/ui";
import { Watch } from "lucide-react";
import { useRouter } from "next/navigation";
import type { PrivateApplication } from "@contracts/contracts-identity/accounts";
import { authenticatedRequest } from "@/features/identity/session";
import { submittedOn } from "@/features/identity/shared";
import { PageHeader, PageLayout } from "@/shell/page-header";
import { ListingSkeleton } from "./row-skeleton";
import { useLocale } from "@/shell/locale-context";
import { useAccessContext } from "@/shell/access-context";
import { slotsFor } from "@/registry-loader";
import { listingApiFor, scopedHref } from "./api";
import { copy } from "./copy";
import { Failure, ListingCards, SellingAs, SlotBoundary, signedOut, useSellingAs, watchName } from "./components";

export default function Dashboard() {
  const access = useAccessContext(),
    selling = useSellingAs(),
    organization = selling.organization;
  return (
    <Workspace
      key={`${access.fingerprint}:${organization}`}
      fingerprint={access.fingerprint}
      organization={organization}
      selling={selling}
    />
  );
}
function Workspace({
  fingerprint,
  organization,
  selling,
}: {
  fingerprint: string | null;
  organization: string | null;
  selling: ReturnType<typeof useSellingAs>;
}) {
  const locale = useLocale(),
    t = copy(locale),
    router = useRouter(),
    tag = locale === "ar" ? "ar-LB" : "en-US";
  const listingApi = useMemo(
    () => listingApiFor(fingerprint, organization),
    [fingerprint, organization],
  );
  const own = useQuery({
    queryKey: ["seller-listings", fingerprint, organization],
    queryFn: () => listingApi.list(),
    retry: false,
    refetchInterval: (query) => (signedOut(query.state.error) ? false : 15000),
  });
  const workspace = useQuery({
    queryKey: ["seller-workspace", fingerprint, organization],
    queryFn: () => listingApi.workspace(),
    retry: false,
    refetchInterval: (query) => (signedOut(query.state.error) ? false : 10000),
  });
  // A private seller whose application is still being reviewed sees that first.
  const application = useQuery({
    queryKey: ["seller-workspace-application", fingerprint],
    enabled: Boolean(fingerprint) && !organization,
    queryFn: ({ signal }) => authenticatedRequest<{ application: PrivateApplication | null }>(
      "/api/web/v1/identity/v1/private-seller/applications/me", { signal, accessFingerprint: fingerprint ?? undefined }),
    retry: false,
  });
  const pending = !organization && application.data?.application?.status === "pending" ? application.data.application : null;
  const submitted = pending ? submittedOn(pending.updated_at, locale === "ar" ? "ar" : "en") || null : null;
  const data = workspace.isError ? undefined : workspace.data;
  // Auctions and sales name the watch they are for. An auction whose listing is beyond the first page is read
  // on its own; a sale carries only its watch, so one beyond the first page reads as "A watch you sell".
  const watches = useMemo(() => new Map((own.data?.items ?? []).flatMap(row => [[row.id, row], [row.physical_watch_id, row]] as const)), [own.data]);
  const missing = useMemo(() => own.data && data?.bids.status === "available"
    ? [...new Set(data.bids.data.items.map(auction => auction.listing_id))].filter(id => !watches.has(id)) : [], [own.data, data, watches]);
  const further = useQueries({ queries: missing.map(id => ({
    queryKey: ["seller-auction-listing", fingerprint, organization, id],
    queryFn: () => listingApi.read(id), retry: false, staleTime: 60_000,
  })) });
  // A guest sees only the sign-in wall: the panels below would otherwise report a service as down.
  const guest = [own.error, workspace.error].find(signedOut);
  if (guest) return (
    <PageLayout className="le-page">
      <PageHeader title={t.dashboard} count={t.workspaceIntro} />
      <Failure error={guest} t={t} locale={locale} />
    </PageLayout>
  );
  return (
    <PageLayout className="le-page">
      <PageHeader title={t.dashboard} count={t.workspaceIntro} actions={[
        { id: "listings", label: t.listings, icon: Watch, primary: true, onSelect: () => router.push(scopedHref(`/${locale}/seller/listings`, organization)) },
      ]} tools={<SellingAs selling={selling} />} />
      {pending && (
        <section className="le-panel le-application" role="status">
          <h2>{t.applicationTitle}</h2>
          <p>{t.applicationBody}</p>
          {submitted && <p className="le-muted">{t.submittedOn.replace("{date}", submitted)}</p>}
          <ButtonLink chonk variant="outline" size="sm" href={`/${locale}/seller/verification`}>{t.viewApplication}</ButtonLink>
        </section>
      )}
      {own.error && (
        <Failure
          error={own.error}
          t={t}
          locale={locale}
          retry={() => void own.refetch()}
        />
      )}
      {own.isPending ? (
        <ListingSkeleton label={t.loading} />
      ) : (
        own.data && (
          <>
            <div className="le-workspace-summaries">
              <section className="le-panel">
                <span>{t.draft}</span>
                <strong>{own.data.counts.draft}</strong>
              </section>
              <section className="le-panel">
                <span>{t.published}</span>
                <strong>{own.data.counts.published}</strong>
              </section>
              <section className="le-panel">
                <span>{t.publication_pending}</span>
                <strong>{own.data.counts.publication_pending}</strong>
              </section>
            </div>
            <ListingCards
              rows={own.data.items}
              t={t}
              locale={locale}
              organization={organization}
            />
          </>
        )
      )}
      <div className="le-workspace-sections">
        <section className="le-panel">
          <h2>{t.currentBids}</h2>
          {workspace.isPending ? (
            <p role="status">{t.loading}</p>
          ) : data?.bids.status === "available" ? (
            data.bids.data.items.length ? (
              <ul className="le-activity-list">
                {data.bids.data.items.map((auction) => {
                  const row = watches.get(auction.listing_id) ?? further[missing.indexOf(auction.listing_id)]?.data;
                  const name = row ? watchName(row, t) : t.unknownWatch;
                  const price = new Intl.NumberFormat(tag, { style: "currency", currency: auction.currency }).format(auction.current_minor / 100);
                  return (
                    <li key={auction.id}>
                      <span className="le-activity-cover"><Watch aria-hidden="true" /></span>
                      <span className="le-activity-name"><bdi>{name}</bdi></span>
                      {/* Before the first bid the amount is the opening price, not a bid. */}
                      <span>{auction.accepted_sequence > 0 ? t.currentBid : t.openingPrice} <strong><bdi>{price}</bdi></strong>
                        {auction.accepted_sequence > 0 && <> · {t.acceptedBids.replace("{count}", new Intl.NumberFormat(tag).format(auction.accepted_sequence))}</>}</span>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p>{t.noAuctions}</p>
            )
          ) : (
            <p>{t.unavailable}</p>
          )}
          <ButtonLink chonk
            variant="outline"
            href={scopedHref(`/${locale}/seller/auctions`, organization)}
          >
            {t.manageAuctions}
          </ButtonLink>
        </section>
        <section className="le-panel">
          <h2>{t.sales}</h2>
          {workspace.isPending ? (
            <p role="status">{t.loading}</p>
          ) : data?.sales.status === "available" ? (
            data.sales.data.items.length ? (
              <ul className="le-activity-list">
                {data.sales.data.items.map((sale) => {
                  const row = watches.get(sale.watch_id);
                  return (
                    <li key={sale.id}>
                      <span className="le-activity-name"><bdi>{row ? watchName(row, t) : t.unknownWatch}</bdi></span>
                      <strong>{t[sale.state]}</strong>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p>{t.noSales}</p>
            )
          ) : (
            <p>{t.unavailable}</p>
          )}
        </section>
        <section className="le-panel">
          <h2>{t.payout}</h2>
          <p>{t.payoutHint}</p>
        </section>
      </div>
      <SellerSlots locale={locale} fingerprint={fingerprint} />
    </PageLayout>
  );
}
// Registered contributions own their source DTOs; this workspace does not recreate
// bidding, reservation or payout business state. Optional slots stay independent.
function SellerSlots({
  locale,
  fingerprint,
}: {
  locale: "en" | "ar";
  fingerprint: string | null;
}) {
  const t = copy(locale);
  const slots = useMemo(
    () =>
      slotsFor("seller.dashboard").map((slot) => ({
        id: slot.id,
        Component: lazy(slot.load),
      })),
    [],
  );
  return (
    <>
      {slots.map(({ id, Component }) => (
        <SlotBoundary key={id} unavailable={t.unavailable} retry={t.retry}>
          <Suspense fallback={null}>
            <Component
              locale={locale}
              accessFingerprint={fingerprint ?? undefined}
            />
          </Suspense>
        </SlotBoundary>
      ))}
    </>
  );
}
