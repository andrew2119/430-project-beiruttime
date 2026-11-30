"use client";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { ButtonLink, BidiReference } from "@beirut-time/ui";
import { Watch } from "lucide-react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ButtonLink as SignInLink, Card, State } from "@beirut-time/ui/foundation";
import { UnreadNotices } from "@/features/proxy-bid/buyer-workspace";
import { memberGrant, useBusinessName } from "@/shell/foundation/navigation";
import { signInHref, useSession, useSessionState } from "@/features/identity/session";
import { PageHeader, PageLayout } from "@/shell/page-header";
import { ListingSkeleton } from "./row-skeleton";
import { useLocale } from "@/shell/locale-context";
import { useAccessContext } from "@/shell/access-context";
import { slotsFor } from "@/registry-loader";
import { listingApiFor, scopedHref } from "./api";
import { copy } from "./copy";
import { Failure, ListingCards, SlotBoundary } from "./components";
import { useListingNames } from "./names";

export default function Dashboard() {
  const access = useAccessContext(),
    organization = useSearchParams().get("organization_id"),
    locale = useLocale(),
    t = copy(locale),
    session = useSession(),
    state = useSessionState();
  // A signed-out visitor has no workspace to read, so nothing is reported as unavailable.
  if (!session && state === "signed-out")
    return (
      <PageLayout className="le-page">
        <PageHeader title={t.dashboard} count={t.workspaceIntro} />
        <State title={t.signIn} body={t.dashboardSignIn}>
          <SignInLink raised href={signInHref(scopedHref("/seller/dashboard", organization), locale)}>{t.signIn}</SignInLink>
        </State>
      </PageLayout>
    );
  if (!session && state === "restoring")
    return (
      <PageLayout className="le-page">
        <PageHeader title={t.dashboard} count={t.workspaceIntro} />
        <ListingSkeleton label={t.loading} />
      </PageLayout>
    );
  return (
    <Workspace
      key={`${access.fingerprint}:${organization}`}
      fingerprint={access.fingerprint}
      organization={organization}
    />
  );
}
function Workspace({
  fingerprint,
  organization,
}: {
  fingerprint: string | null;
  organization: string | null;
}) {
  const locale = useLocale(),
    t = copy(locale),
    router = useRouter();
  const listingApi = useMemo(
    () => listingApiFor(fingerprint, organization),
    [fingerprint, organization],
  );
  const own = useQuery({
    queryKey: ["seller-listings", fingerprint, organization],
    queryFn: () => listingApi.list(),
    retry: false,
    refetchInterval: 15000,
  });
  const workspace = useQuery({
    queryKey: ["seller-workspace", fingerprint, organization],
    queryFn: () => listingApi.workspace(),
    retry: false,
    refetchInterval: 10000,
  });
  const data = workspace.isError ? undefined : workspace.data;
  // Activity names its watch from the seller's own stock; a record's reference is never shown.
  const { named, waiting } = useListingNames(fingerprint, organization, own.data?.items, [
    ...(data?.bids.status === "available" ? data.bids.data.items.map((bid) => bid.listing_id) : []),
    ...(data?.sales.status === "available" ? data.sales.data.items.map((sale) => sale.listing_id) : []),
  ]);
  const nameOf = (listing: string | undefined) =>
    (listing && named.get(listing)) || (listing && waiting.has(listing) ? t.loading : t.olderListing);
  const access = useAccessContext(),
    business = useBusinessName(organization),
    shop = memberGrant(useSession(), organization),
    member = access.roles.some((role) => role === "dealer" || role === "brand"),
    shopRoles: readonly string[] = shop?.roles ?? access.roles,
    brand = shopRoles.includes("brand");
  return (
    <PageLayout className="le-page">
      <PageHeader title={t.dashboard} count={t.workspaceIntro} actions={[
        { id: "listings", label: t.listings, icon: Watch, primary: true, onSelect: () => router.push(scopedHref(`/${locale}/seller/listings`, organization)) },
      ]} />
      {member && (
        <ManageShop
          name={business ?? t.yourBusiness}
          quotes={brand ? "brand-quotes" : "repair-quotes"}
          organization={shop?.organization_id ?? null}
          locale={locale}
        />
      )}
      {fingerprint && <UnreadNotices scope={fingerprint} locale={locale} />}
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
                {data.bids.data.items.map((auction) => (
                  <li key={auction.id}>
                    <bdi>{nameOf(auction.listing_id)}</bdi>
                    <span>
                      {auction.accepted_sequence} {t.acceptedBids}
                    </span>
                    <strong>
                      <BidiReference>
                        {new Intl.NumberFormat(
                          locale === "ar" ? "ar-LB" : "en-US",
                          { style: "currency", currency: auction.currency },
                        ).format(auction.current_minor / 100)}
                      </BidiReference>
                    </strong>
                  </li>
                ))}
              </ul>
            ) : (
              <p>{t.noAuctions}</p>
            )
          ) : data?.bids.status === "not_permitted" ? (
            <>
              <p>{organization ? t.auctionsNotAllowed : t.auctionsNeedApproval}</p>
              {!organization && (
                <ButtonLink chonk variant="outline" href={`/${locale}/seller/verification`}>
                  {t.sellerVerification}
                </ButtonLink>
              )}
            </>
          ) : (
            <p>{t.unavailable}</p>
          )}
          <ButtonLink
            variant="outline"
            href={scopedHref(`/${locale}/seller/auctions`, organization)}
          >
            {t.auction} ↗
          </ButtonLink>
        </section>
        <section className="le-panel">
          <h2>{t.sales}</h2>
          {workspace.isPending ? (
            <p role="status">{t.loading}</p>
          ) : data?.sales.status === "available" ? (
            data.sales.data.items.length ? (
              <ul className="le-activity-list">
                {data.sales.data.items.map((sale) => (
                  <li key={sale.id}>
                    <bdi>{nameOf(sale.listing_id ?? own.data?.items.find((row) => row.physical_watch_id === sale.watch_id)?.id)}</bdi>
                    <strong>{t[sale.state]}</strong>
                  </li>
                ))}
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
/** The business workspace opens on the shop it manages, in place of a home card. */
function ManageShop({
  name,
  quotes,
  organization,
  locale,
}: {
  name: string;
  quotes: string;
  organization: string | null;
  locale: "en" | "ar";
}) {
  const t = copy(locale),
    [before, after = ""] = t.manageShop.split("{business}");
  const rows = [
    { href: "/seller/listings", label: t.shopStock },
    { href: "/offers", label: t.shopOffers },
    { href: "/business/membership", label: t.shopColleagues },
    { href: "/business-intake", label: t.shopWork },
    { href: `/${quotes}`, label: t.shopQuotes },
  ];
  return (
    <Card className="le-manage-shop">
      <h2>
        {before}
        <bdi>{name}</bdi>
        {after}
      </h2>
      <p>{t.manageShopBody}</p>
      <ul className="le-activity-list">
        {rows.map((row) => (
          <li key={row.href}>
            <Link href={scopedHref(`/${locale}${row.href}`, organization)}>{row.label}</Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}
// Registered contributions own their source DTOs; this workspace does not recreate
// bidding, reservation or payout business state. Optional slots stay independent.
import { lazy, Suspense, useMemo } from "react";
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
