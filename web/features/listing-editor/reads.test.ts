import { beforeEach, expect, it, vi } from "vitest";
import type { Page } from "@contracts/contracts-catalog/listings/v1";
const { authenticatedRequest } = vi.hoisted(() => ({ authenticatedRequest: vi.fn() }));
vi.mock("@/features/identity/session", () => ({ authenticatedRequest, refreshSession: vi.fn() }));
import { isPagedRead } from "@/lib/page-speed/definition";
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
