"use client";
import { Component, type ReactNode, useEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { useLocale } from "@/shell/locale-context";
import { signInHref, useSession } from "@/features/identity/session";
import { ApiError } from "@/lib/api/client";
import { AnimatedList, BidiReference, ImageFrame, State, StatusBadge } from "@beirut-time/ui";
import { Button, ButtonLink } from "@beirut-time/ui/foundation";
import { Watch, Wallet, RotateCcw } from "lucide-react";
import Link from "next/link";
import { coverPressLook } from '@/lib/press-look';
import type { Listing } from "@contracts/contracts-catalog/listings/v1";
import { listingApiFor, scopedHref } from "./api";
import { copy, type Copy } from "./copy";
import { correctionFields } from "./validation";
import "./row-cover.css";

const WAITING: Record<string, keyof Copy> = {
  possession_proof_required: "waitingForSeller",
  possession_review_required: "waitingForReviewer",
  possession_review_suspended: "waitingForSuspendedReview",
  duplicate_stock_review_required: "waitingForStockReview",
};
/** A publication waiting for a person's review says who acts next and when, not that it failed. */
export function ReviewWaiting({ error, t, locale, revision, retry }: {
  error: ApiError; t: Copy; locale: string; revision: boolean; retry?: () => void;
}) {
  const { pending_reason: reason, next_actor: actor, next_review_at: at, subject_id: listing } = error.details;
  const due = typeof at === "string" && !Number.isNaN(Date.parse(at))
    ? new Date(at).toLocaleString(locale, { timeZone: "Asia/Beirut", dateStyle: "medium", timeStyle: "short" }) : null;
  const key = typeof reason === "string" ? WAITING[reason] : undefined;
  const step = key === "waitingForReviewer" && actor === "operator" ? "waitingForAssignment" : key ?? "waitingForReview";
  const body = [revision ? t.waitingRevisionVisible : t.waitingDraftPrivate, t[step], due && actor !== "seller" ? t.waitingExpected.replace("{time}", due) : ""]
    .filter(Boolean).join(" ");
  return (
    <div role="status">
      <State title={key === "waitingForStockReview" ? t.waitingStockTitle : key ? t.waitingTitle : t.waitingReviewTitle} body={body}>
        {actor === "seller" && typeof listing === "string" && (
          <ButtonLink raised href={`/${locale}/seller/verification?listing=${encodeURIComponent(listing)}#possession`}>{t.startPossessionProof}</ButtonLink>
        )}
        {retry && <Button raised variant="outline" onClick={retry}>{t.checkAgain}</Button>}
      </State>
    </div>
  );
}
export function Failure({
  error,
  t,
  locale,
  retry,
  revision = false,
}: {
  revision?: boolean;
  error: unknown;
  t: Copy;
  locale: string;
  retry?: () => void;
}) {
  const pathname = usePathname(),
    search = useSearchParams().toString();
  if (error instanceof ApiError && error.status === 409 && error.code === "publication_review_pending")
    return <ReviewWaiting error={error} t={t} locale={locale} revision={revision} retry={retry} />;
  const code = error instanceof ApiError ? error.code : "";
  const denied = error instanceof ApiError && error.status === 401;
  const messages:Record<string,string> = {
    stale_revision:t.stale,listing_incomplete:t.complete,invalid_image:t.photoHint,
    edit_pending:t.editPending,listing_frozen:t.revisionBlocked,
    auction_edit_denied:t.revisionBlocked,edit_denied:t.revisionBlocked,
    sale_mode_frozen:t.saleModeFrozen,
    seller_scope_required:t.sellerScopeRequired,
    publication_review_pending:revision ? t.revisionReviewPending : t.publicationReviewPending,
    publication_review_denied:revision ? t.revisionReviewDenied : t.publicationReviewDenied,
  };
  const message = denied ? t.signInBody
    : error instanceof ApiError && error.status === 403 ? t.forbidden
    : messages[code] ?? (error instanceof ApiError && error.status === 503 ? t.unavailable : t.error);
  const fields = correctionFields(
    error instanceof ApiError ? error.details.fields : null,
  );
  // A person in several selling businesses picks the one this page acts for.
  const businesses = code === "seller_scope_required" && error instanceof ApiError && Array.isArray(error.details.organizations)
    ? error.details.organizations.filter((id): id is string => typeof id === "string") : [];
  const here = pathname + (search ? "?" + search : "");
  return (
    <div role="alert">
      <State kind="error" title={denied ? t.signIn : code === "seller_scope_required" ? t.sellerScopeTitle : t.errorTitle} body={message}>
      {fields.length > 0 && (
        <ul className="le-field-errors">
          {fields.map((field) => (
            <li key={field}>{t[field]}</li>
          ))}
        </ul>
      )}
      {businesses.length > 0 && (
        <ul className="le-field-errors">
          {businesses.map((id) => (
            <li key={id}><Link href={scopedHref(here, id)}>{t.sellForBusiness} <BidiReference>{id}</BidiReference></Link></li>
          ))}
        </ul>
      )}
      {denied ? (
        <ButtonLink raised
          href={signInHref(
            pathname + (search ? "?" + search : ""),
            locale === "ar" ? "ar" : "en",
          )}
        >
          {t.signIn}
        </ButtonLink>
      ) : (
        retry && businesses.length === 0 && <Button raised onClick={retry}>{t.retry}</Button>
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
    <StatusBadge hue={row.is_hidden ? "neutral" : row.status === "published" ? "green" : row.status === "publication_pending" || row.status === "paused" || row.status === "withdrawal_pending" ? "orange" : "neutral"}>
      {row.is_hidden ? t.hidden : t[row.status]}
    </StatusBadge>
  );
}
export function OwnerPhoto({
  listingId,
  assetId,
  alt,
  compact = false,
}: {
  listingId: string;
  assetId: string;
  alt: string;
  /** A row thumbnail has no room for words: its retry is an icon carrying the same name. */
  compact?: boolean;
}) {
  const [url, setUrl] = useState<string | null>(null),
    [failed, setFailed] = useState(false),
    [attempt, setAttempt] = useState(0);
  const t = copy(useLocale()),
    session = useSession();
  useEffect(() => {
    let alive = true,
      reader: FileReader | undefined;
    listingApiFor(session?.access_fingerprint ?? null)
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
  }, [listingId, assetId, attempt, session]);
  return (
    <div className="le-photo-frame">
      <Watch aria-hidden="true" />
      {failed && (
        <Button raised
          variant="outline" className="le-photo-retry" aria-label={t.retry}
          onClick={() => {
            setFailed(false);
            setAttempt(attempt + 1);
          }}
        >
          {compact ? <RotateCcw aria-hidden="true" /> : t.retry}
        </Button>
      )}
      {url && (
        <ImageFrame localPreview src={url} alt={alt} className="ui-image-frame-fill" placeholder={<Watch aria-hidden="true" />} />
      )}
    </div>
  );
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
  return (
    <AnimatedList items={rows} getKey={row => row.id} className="le-listing-rows">
      {row => <article className="le-watch-row pg-row">
        <Link className="le-row-open" href={scopedHref(`/${locale}/seller/listings/${row.id}`, organization)} aria-label={`${row.status === "published" ? t.review : t.next}: ${row.facts.brand} ${row.facts.model}`} onPointerDown={coverPressLook.onPointerDown} onPointerUp={coverPressLook.onPointerUp} onPointerCancel={coverPressLook.onPointerCancel} onClickCapture={coverPressLook.onClickCapture} />
        <div className="le-row-chevron-spacer" aria-hidden="true" />
        <div className="le-row-cover">
          {row.cover_id ? <OwnerPhoto compact key={row.cover_id} listingId={row.id} assetId={row.cover_id} alt={`${row.facts.brand} ${row.facts.model}`} /> : <Watch aria-hidden="true" />}
        </div>
        <div className="le-row-info">
          <h2>{row.facts.brand || t.notSet} {row.facts.model}</h2>
          <p><BidiReference>{row.facts.reference || t.notSet}</BidiReference> · {row.facts.location || t.notSet}{row.is_demo && <> · {t.demo}</>}</p>
        </div>
        <div className="le-row-price"><span className="le-wallet"><Wallet aria-hidden="true" /></span><BidiReference>{row.facts.price_minor ? new Intl.NumberFormat(locale === "ar" ? "ar-LB" : "en-US", {style:"currency",currency:"USD"}).format(row.facts.price_minor / 100) : "—"}</BidiReference></div>
        <div className="le-row-status"><Status row={row} t={t} /></div>
      </article>}
    </AnimatedList>
  );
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
        <Button raised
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
