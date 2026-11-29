"use client";
import { Component, type ReactNode, useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useLocale } from "@/shell/locale-context";
import { signInHref, useSession } from "@/features/identity/session";
import { ApiError } from "@/lib/api/client";
import { AnimatedList, Button, ButtonLink, BidiReference, ImageFrame, State, StatusBadge } from "@beirut-time/ui";
import { Watch, Wallet } from "lucide-react";
import Link from "next/link";
import { coverPressLook } from '@/lib/press-look';
import { ActingFor, MYSELF, SELLING, choiceLabel, useActingChoices, useActingFor } from "@/features/identity/acting-for";
import type { Listing } from "@contracts/contracts-catalog/listings/v1";
import { listingApiFor, scopedHref } from "./api";
import { copy, type Copy } from "./copy";
import { correctionFields } from "./validation";

const WAITING: Record<string, keyof Copy> = {
  possession_proof_required: "waitingForSeller",
  possession_review_required: "waitingForReviewer",
  possession_review_suspended: "waitingForSuspendedReview",
  duplicate_stock_review_required: "waitingForStockReview",
};
/** A publication waiting for a person's review says who acts next and when, not that it failed. */
export function ReviewWaiting({ error, t, locale, revision, retry, listing: known }: {
  error: ApiError; t: Copy; locale: string; revision: boolean; retry?: () => void; listing?: string;
}) {
  const { pending_reason: reason, next_actor: actor, next_review_at: at, subject_id: subject } = error.details;
  // The proof always opens for this listing: the answer names it, or the page that asked knows it.
  const listing = typeof subject === "string" ? subject : known;
  const due = typeof at === "string" && !Number.isNaN(Date.parse(at))
    ? new Date(at).toLocaleString(locale, { timeZone: "Asia/Beirut", dateStyle: "medium", timeStyle: "short" }) : null;
  const key = typeof reason === "string" ? WAITING[reason] : undefined;
  const step = key === "waitingForReviewer" && actor === "operator" ? "waitingForAssignment" : key ?? "waitingForReview";
  const body = [revision ? t.waitingRevisionVisible : t.waitingDraftPrivate, t[step], due && actor !== "seller" ? t.waitingExpected.replace("{time}", due) : ""]
    .filter(Boolean).join(" ");
  return (
    <div role="status">
      <State title={key === "waitingForStockReview" ? t.waitingStockTitle : key ? t.waitingTitle : t.waitingReviewTitle} body={body}>
        {actor === "seller" ? (
          <ButtonLink chonk href={`/${locale}/seller/verification${typeof listing === "string" ? `?listing=${encodeURIComponent(listing)}` : ""}#possession`}>{t.startPossessionProof}</ButtonLink>
        ) : retry && <Button chonk variant="outline" onClick={retry}>{t.checkAgain}</Button>}
      </State>
    </div>
  );
}
/** Nobody is signed in: the answer is the sign-in wall, not a fault. */
export const signedOut = (error: unknown): error is ApiError => error instanceof ApiError && error.status === 401;

export function Failure({
  error,
  t,
  locale,
  retry,
  revision = false,
  listing,
  ownership,
}: {
  revision?: boolean;
  error: unknown;
  t: Copy;
  locale: string;
  retry?: () => void;
  /** The listing the answer is about, so the possession proof opens for it. */
  listing?: string;
  /** The ownership promise worded for who sells, for a correction on that field. */
  ownership?: string;
}) {
  const pathname = usePathname(),
    search = useSearchParams().toString();
  if (error instanceof ApiError && error.status === 409 && error.code === "publication_review_pending")
    return <ReviewWaiting error={error} t={t} locale={locale} revision={revision} retry={retry} listing={listing} />;
  const code = error instanceof ApiError ? error.code : "";
  const denied = signedOut(error);
  const messages:Record<string,string> = {
    stale_revision:t.stale,listing_incomplete:t.complete,invalid_image:t.photoHint,
    edit_pending:t.editPending,listing_frozen:t.revisionBlocked,
    auction_edit_denied:t.revisionBlocked,edit_denied:t.revisionBlocked,
    sale_mode_frozen:t.saleModeFrozen,listing_moderated:t.publishModerated,
    seller_scope_required:t.sellerScopeRequired,
    publication_review_pending:revision ? t.revisionReviewPending : t.publicationReviewPending,
    publication_review_denied:revision ? t.revisionReviewDenied : t.publicationReviewDenied,
  };
  // A named answer wins over the plain status, so a hidden listing is never read as a missing permission.
  const message = denied ? t.signInBody
    : messages[code] ?? (error instanceof ApiError && error.status === 403 ? t.forbidden
    : error instanceof ApiError && error.status === 503 ? t.unavailable : t.error);
  const fields = correctionFields(
    error instanceof ApiError ? error.details.fields : null,
  );
  // A person in several selling businesses picks the one this page acts for in "Selling as".
  const scope = code === "seller_scope_required";
  return (
    <div role="alert">
      <State kind="error" title={denied ? t.signIn : scope ? t.sellerScopeTitle : t.errorTitle} body={message}>
      {fields.length > 0 && (
        <ul className="le-field-errors">
          {fields.map((field) => (
            <li key={field}>{field === "ownership" && ownership ? ownership : t[field]}</li>
          ))}
        </ul>
      )}
      {denied ? (
        <ButtonLink chonk
          href={signInHref(
            pathname + (search ? "?" + search : ""),
            locale === "ar" ? "ar" : "en",
          )}
        >
          {t.signIn}
        </ButtonLink>
      ) : (
        retry && !scope && <Button chonk onClick={retry}>{t.retry}</Button>
      )}
      {error instanceof ApiError && error.requestId && (
        <small>
          <BidiReference>{error.requestId}</BidiReference>
        </small>
      )}
      </State>
    </div>
  );
}
export function Status({ row, t }: { row: Listing; t: Copy }) {
  return (
    <StatusBadge hue={row.is_hidden ? "neutral" : row.status === "published" ? "green" : row.status === "publication_pending" ? "orange" : "neutral"}>
      {row.is_hidden ? t.hidden : t[row.status]}
    </StatusBadge>
  );
}
export function OwnerPhoto({
  listingId,
  assetId,
  alt,
  organization,
}: {
  listingId: string;
  assetId: string;
  alt: string;
  /** The business the page sells for; absent, the page's own link decides. */
  organization?: string | null;
}) {
  const [url, setUrl] = useState<string | null>(null),
    [failed, setFailed] = useState(false),
    [attempt, setAttempt] = useState(0);
  const t = copy(useLocale()),
    session = useSession();
  useEffect(() => {
    let alive = true,
      reader: FileReader | undefined;
    (organization === undefined ? listingApiFor(session?.access_fingerprint ?? null) : listingApiFor(session?.access_fingerprint ?? null, organization))
      .file(listingId, assetId, session)
      .then((blob) => {
        if (!alive) return;
        // The shell intentionally allows data previews, not blob image sources.
        // Keep this watch-only preview in component memory and fence late readers.
        reader = new FileReader();
        reader.onload = () => {
          const value = reader?.result;
          if (alive && typeof value === "string") setUrl(value);
        };
        reader.onerror = () => {
          if (alive) setFailed(true);
        };
        reader.readAsDataURL(blob);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
      if (reader?.readyState === FileReader.LOADING) reader.abort();
    };
  }, [listingId, assetId, attempt, session, organization]);
  return (
    <div className="le-photo-frame">
      <Watch aria-hidden="true" />
      {failed && (
        <Button chonk
          variant="outline" size="sm" className="le-photo-retry"
          onClick={() => {
            setFailed(false);
            setAttempt(attempt + 1);
          }}
        >
          {t.retry}
        </Button>
      )}
      {url && (
        <ImageFrame src={url} alt={alt} className="ui-image-frame-fill" placeholder={<Watch aria-hidden="true" />} />
      )}
    </div>
  );
}
/** The watch's name for sentences and labels, never a placeholder dash. */
export function watchName(row: Listing, t: Copy) {
  return [row.facts.brand, row.facts.model].map(part => part.trim()).filter(Boolean).join(" ") || t.untitledWatch;
}
export function ListingCards({
  rows,
  t,
  locale,
  organization = null,
}: {
  rows: Listing[];
  t: Copy;
  locale: string;
  organization?: string | null;
}) {
  const money = new Intl.NumberFormat(locale === "ar" ? "ar-LB" : "en-US", { style: "currency", currency: "USD" });
  const day = new Intl.DateTimeFormat(locale === "ar" ? "ar-LB" : "en-US", { timeZone: "Asia/Beirut", dateStyle: "medium" });
  return (
    <AnimatedList items={rows} getKey={row => row.id} className="le-listing-rows">
      {row => {
        const name = watchName(row, t);
        const published = row.status === "published" && row.published_at && !Number.isNaN(Date.parse(row.published_at)) ? day.format(new Date(row.published_at)) : null;
        const details = [row.facts.reference.trim() && <bdi key="reference">{row.facts.reference}</bdi>, row.facts.location.trim(), published && t.publishedOn.replace("{date}", published), row.is_demo && t.demo].filter(Boolean);
        return <article className="le-watch-row">
          <Link className="le-row-open" href={scopedHref(`/${locale}/seller/listings/${row.id}`, organization)} aria-label={(row.status === "published" ? t.manageWatch : t.editWatch).replace("{watch}", name)}
            onPointerDown={coverPressLook.onPointerDown} onPointerUp={coverPressLook.onPointerUp} onPointerCancel={coverPressLook.onPointerCancel} onClickCapture={coverPressLook.onClickCapture} />
          <div className="le-row-chevron-spacer" aria-hidden="true" />
          <div className="le-row-cover">
            {row.cover_id ? <OwnerPhoto key={row.cover_id} listingId={row.id} assetId={row.cover_id} alt={name} organization={organization} /> : <Watch aria-hidden="true" />}
          </div>
          <div className="le-row-info">
            <h2><bdi>{name}</bdi></h2>
            {details.length > 0 && <p>{details.flatMap((part, index) => index ? [" · ", part] : [part])}</p>}
          </div>
          <div className="le-row-price"><span className="le-wallet"><Wallet aria-hidden="true" /></span>{row.facts.price_minor ? <bdi>{money.format(row.facts.price_minor / 100)}</bdi> : t.noPrice}</div>
          <div className="le-row-status"><Status row={row} t={t} /></div>
        </article>;
      }}
    </AnimatedList>
  );
}

/**
 * Who these seller pages sell for. The choice lives in the page's link, so every request and every
 * link the page makes names the business; a business member starts as their first business, and
 * the choice is kept for the tab when they move between pages. Myself is offered only to someone who
 * may sell personally, because the service lists a member without that approval for their business.
 */
export function useSellingAs() {
  const params = useSearchParams(), router = useRouter(), pathname = usePathname();
  const linked = params.get("organization_id");
  const acting = useActingFor("selling", SELLING, linked, { personal: "identity.listings.publish", first: true });
  const choices = useActingChoices(acting.organizations, acting.myself);
  // Until the session is back, only the link is known.
  const organization = acting.session ? (acting.value === MYSELF ? null : acting.value) : linked;
  const relink = (next: string | null) => {
    const query = new URLSearchParams(params.toString());
    if (next) query.set("organization_id", next); else query.delete("organization_id");
    const search = query.toString();
    router.replace(pathname + (search ? "?" + search : ""), { scroll: false });
  };
  // A business member who arrived without a business in the link gets it written in.
  useEffect(() => { if (acting.session && organization !== linked) relink(organization); });
  const choose = (next: string) => { acting.choose(next); relink(next === MYSELF ? null : next); };
  return { organization, value: acting.value, choices, choose, name: choiceLabel(choices, acting.value) };
}
/** The business a listing is listed by, when it has one. */
export function useListingSeller(organization: string | null) {
  const acting = useActingFor("selling", SELLING, organization);
  const choices = useActingChoices(acting.organizations);
  return { listedBy: organization ? choiceLabel(choices, organization) : null };
}
/** The "Selling as" picker; it hides itself when the seller has only one choice. */
export function SellingAs({ selling, disabled }: { selling: ReturnType<typeof useSellingAs>; disabled?: boolean }) {
  return <ActingFor id="selling-as" selling choices={selling.choices} value={selling.value} onValueChange={selling.choose} disabled={disabled}/>;
}

export class SlotBoundary extends Component<
  { children: ReactNode; unavailable: string; retry: string },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <div className="le-notice" role="status">
        <p>{this.props.unavailable}</p>
        <Button chonk
          variant="outline"
          onClick={() => window.location.reload()}
        >
          {this.props.retry}
        </Button>
      </div>
    ) : (
      this.props.children
    );
  }
}
