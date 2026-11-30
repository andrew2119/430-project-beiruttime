"use client";
import { useQueries } from "@tanstack/react-query";
import { listingApiFor } from "./api";

type Named = { id: string; facts: { brand: string; model: string } };

/** Names of the seller's listings that are not on the page already read, each read by itself. */
export function useListingNames(
  fingerprint: string | null,
  organization: string | null,
  known: readonly Named[] | undefined,
  ids: readonly (string | undefined)[],
) {
  const named = new Map<string, string>();
  const keep = (row: Named) => {
    const title = `${row.facts.brand} ${row.facts.model}`.trim();
    if (title) named.set(row.id, title);
  };
  known?.forEach(keep);
  const missing = known
    ? [...new Set(ids.filter((id): id is string => !!id && !known.some((row) => row.id === id)))]
    : [];
  const reads = useQueries({
    queries: missing.map((id) => ({
      queryKey: ["seller-listing-name", fingerprint, organization, id],
      queryFn: () => listingApiFor(fingerprint, organization).read(id),
      retry: false,
      staleTime: 300000,
    })),
  });
  reads.forEach((read) => {
    if (read.data) keep(read.data);
  });
  const waiting = new Set(missing.filter((_, index) => reads[index].isPending));
  return { named, waiting };
}
