import { beforeEach, expect, it, vi } from "vitest";
import type { Page } from "@contracts/contracts-catalog/listings/v1";
const { authenticatedRequest } = vi.hoisted(() => ({ authenticatedRequest: vi.fn() }));
vi.mock("@/features/identity/session", () => ({ authenticatedRequest, refreshSession: vi.fn() }));
import { InfiniteQueryObserver } from "@tanstack/react-query";
import { isPagedRead, pagedOptionsFor } from "@/lib/page-speed/definition";
import { createReadScope } from "@/lib/page-speed/scope";
import { sellerListingsPagesRead } from "./reads";
beforeEach(() => vi.clearAllMocks());

it("keeps one paged question per seller and organization, asked only by the open page", () => {
  const read = sellerListingsPagesRead("owner", "org");
  expect(isPagedRead(read)).toBe(true);
  expect(read.key).toEqual(["listing-editor.listings.v1", "owner", "org"]);
  expect(read.warm).toBe("open-only");
  expect(read.first).toBeUndefined();
});

it("starts at the newest page and continues from the cursor each page returns", async () => {
  authenticatedRequest.mockResolvedValue({ items: [], next_cursor: "c2" });
  const read = sellerListingsPagesRead("owner", null);
  await read.ask(new AbortController().signal, undefined);
  expect(authenticatedRequest.mock.calls[0][0]).toBe("/api/web/v1/catalog/v1/seller/listings");
  await read.ask(new AbortController().signal, "c2");
  expect(authenticatedRequest.mock.calls[1][0]).toContain("before=c2");
  expect(read.next({ items: [], next_cursor: "c2" } as unknown as Page, [])).toBe("c2");
  expect(read.next({ items: [], next_cursor: null } as unknown as Page, [])).toBeUndefined();
});

it("asks again when the list opens after a listing write, so a new or changed listing shows at once", async () => {
  const scope = createReadScope("member:owner");
  try {
    authenticatedRequest.mockResolvedValueOnce({ items: [], next_cursor: null });
    const read = sellerListingsPagesRead("owner", null);
    expect(read.fresh).toBe(0);
    const open = () => new InfiniteQueryObserver(scope.client, pagedOptionsFor(scope, read) as never);
    const first = open();
    const stopFirst = first.subscribe(() => {});
    await vi.waitFor(() => expect(first.getCurrentResult().isSuccess).toBe(true));
    stopFirst();
    expect(authenticatedRequest).toHaveBeenCalledTimes(1);
    // The seller creates a listing elsewhere, then comes back: the list is opened again.
    authenticatedRequest.mockResolvedValueOnce({ items: [{ id: "new" }], next_cursor: null });
    const again = open();
    const stopAgain = again.subscribe(() => {});
    await vi.waitFor(() => expect(authenticatedRequest).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect((again.getCurrentResult().data as { pages: Page[] }).pages[0].items).toEqual([{ id: "new" }]));
    stopAgain();
  } finally {
    scope.clear();
  }
});
