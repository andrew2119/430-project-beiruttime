"use client";
import { useMemo } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";
import { Button, ButtonLink, State } from "@beirut-time/ui";
import { LayoutDashboard, Plus } from "lucide-react";
import { PageHeader, PageLayout } from "@/shell/page-header";
import { ListingSkeleton } from "./row-skeleton";
import { useLocale } from "@/shell/locale-context";
import { useAccessContext } from "@/shell/access-context";
import { listingApiFor, scopedHref } from "./api";
import { copy } from "./copy";
import { Failure, ListingCards, SellingAs, signedOut, useSellingAs } from "./components";
import { NewListing } from "./editor";

export default function ListingsView() {
  const access = useAccessContext(),
    fresh = useSearchParams().get("draft") === "new",
    selling = useSellingAs(),
    organization = selling.organization;
  // A new watch is a blank editor; nothing is created until its first save.
  if (fresh) return <NewListing key={`${access.fingerprint}:${organization}`} selling={selling} />;
  return (
    <ListingIndex
      key={`${access.fingerprint}:${organization}`}
      fingerprint={access.fingerprint}
      organization={organization}
      selling={selling}
    />
  );
}
function ListingIndex({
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
    router = useRouter();
  const listingApi = useMemo(
    () => listingApiFor(fingerprint, organization),
    [fingerprint, organization],
  );
  const query = useInfiniteQuery({
    queryKey: ["listing-editor", fingerprint, organization],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => listingApi.list(pageParam),
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    retry: false,
  });
  const rows = query.data?.pages.flatMap((page) => page.items) ?? [];
  const create = () => router.push(scopedHref(`/${locale}/seller/listings?draft=new`, organization));
  // A guest is offered only the sign-in below: a listing cannot be made before signing in.
  const guest = signedOut(query.error);
  return (
    <PageLayout className="le-page">
      <PageHeader title={t.title} count={t.intro} actions={guest ? undefined : [
        { id: "new", label: t.newListing, phoneLabel: t.newListingShort, icon: Plus, primary: true, onSelect: create },
      ]} tools={guest ? undefined : <>
        <SellingAs selling={selling} />
        <ButtonLink chonk variant="outline" size="sm" href={scopedHref(`/${locale}/seller/dashboard`, organization)}><LayoutDashboard aria-hidden="true" />{t.dashboard}</ButtonLink>
      </>} />
      {Boolean(query.error) && (
        <Failure
          error={query.error}
          t={t}
          locale={locale}
          retry={() => void query.refetch()}
        />
      )}
      {query.isPending ? (
        <ListingSkeleton label={t.loading} />
      ) : rows.length ? (
        <ListingCards
          rows={rows}
          t={t}
          locale={locale}
          organization={organization}
        />
      ) : (
        query.data && (
          <State title={t.empty} body={t.emptyBody}>
            <Button chonk onClick={create}>
              <Plus aria-hidden="true" />{t.newListing}
            </Button>
          </State>
        )
      )}
      {query.hasNextPage && (
        <div className="le-pager">
          <Button chonk
            variant="outline"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            {query.isFetchingNextPage ? t.loading : t.more}
          </Button>
        </div>
      )}
    </PageLayout>
  );
}
